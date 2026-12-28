import { normalize } from "./language.ts";
import { isDeepStrictEqual } from "node:util";
import { changeCart } from "../commerce/cart.ts";
import { mealAt } from "../../../meal.ts";
import { z } from "zod";
import type { Database } from "../db.ts";
import { CommerceError, limits, tighten } from "../commerce/rules.ts";
import { readProfile } from "../profile.ts";
import { parseSearch } from "../commerce/search.ts";
import { deliveries, usual } from "../commerce/preferences.ts";
import * as s from "../mcp/schemas.ts";
import { metered, type Usage } from "./budget.ts";
import { decide, type ActionIssue, type ModelOptions } from "./model.ts";
import { GenieMcp, ToolFailure, type Emit } from "./mcp.ts";

const pending = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("budget"), amount:z.int().positive(), cart:z.uuid().nullable(), version:z.int()}),
  z.object({ kind: z.literal("checkout"), confirmation_id: z.uuid(), total: z.int(),
    accept_budget_override: z.boolean(), extra_confirmation_id: z.uuid().optional() }),
  z.object({ kind: z.literal("cancel"), order_id: z.uuid(), reason: z.string().optional() }),
]);
export const memory = z.object({
  swap: z.object({dish:z.string(), version:z.int(), cart:z.uuid(), name:z.string()}).optional(),
  hi: z.boolean().optional(),
  pending: pending.optional(), order_id: z.uuid().optional(), constraints: limits.optional(),
  discovery: z.object({
    args: s.search.extend({meal:z.enum(["breakfast","lunch","snacks","dinner","late night"]).optional(), personalize:z.boolean().optional()}),
    shown: z.array(z.string()),
  }).optional(),
  numbered: z.boolean().optional(),
  servings: z.int().min(1).max(100).optional(),
  options: z.array(s.dishes.shape.dishes.element.extend({ restaurant: z.string(), restaurant_id: z.string() })).optional(),
});
type Context = z.infer<typeof memory>;
type Cart = z.infer<typeof s.cart>;
type Turn = {
  selection?: {result_id:string; dish_id:string};
  session?: Express.Locals["session"]; db: Database; userId: string; conversationId: string; message: string; context: Context;
  mcp: GenieMcp; options: ModelOptions; signal: AbortSignal; emit: Emit; usage: Usage;
};
const yes = /^(yes(?:,? (?:please|place (?:it|the order)|confirm))?|confirm|place (?:it|the order)|go ahead)[.!]?$/i;
const no = /^(no|no thanks|nevermind|never mind|stop)[.!]?$/i;
const cartSummary = (c: Cart) => c.items.map(i => i.quantity + " × " + i.name).join(", ") + " — ₹" + c.total;

export async function respond(turn: Turn) {
  const normalized = normalize(turn.message, turn.context.hi);
  const hi = turn.context.hi = normalized.hinglish;
  const say = (en: string, roman: string) => hi ? roman : en;
  const message = /^(?:actually,? )?(?:make it|swap|replace|remove|change|add another)\b/i.test(normalized.message)
    ? normalized.message.replace(/^actually,? /i,"").replace(/,? keep everything else the same[.!]?$/i,"")
    : normalized.message;
  const { context, mcp, emit, db, conversationId, userId, signal, usage, options } = turn;
  const awaiting = context.pending;
  delete context.pending;
  const diagnostics: ActionIssue[] = [];
  let cart: Cart | undefined;
  function reply(text: string, extra: Record<string, unknown> = {}, streamed = false) {
    if (!streamed) emit("text", { delta: text });
    return { reply: text, cart, ...(hi && {hinglish:true}), ...(diagnostics.length && { diagnostics }), ...extra };
  }

  async function preview(version?: number, intro = "") {
    // Newly stated restrictions also apply to a cart created earlier or in another chat.
    if (context.constraints && Object.keys(context.constraints).length) {
      const current = cart ?? await mcp.call("view_cart");
      const combined = tighten(limits.parse(current.constraints), context.constraints);
      const line = current.items[0];
      if (line && !isDeepStrictEqual(combined, current.constraints)) {
        cart = await mcp.call("update_cart_item", { dish_id:line.dish_id, quantity:line.quantity,
          constraints:combined, expected_cart_version:version ?? current.version });
        version = cart.version;
      }
    }
    const p = await mcp.call("preview_order", version ? { expected_cart_version: version } : {});
    context.pending = { kind: "checkout", confirmation_id: p.confirmation_id, total: p.total,
      accept_budget_override: p.budget_override_required };
    const { confirmation_id: _privateId, ...display } = p;
    cart = s.cart.strip().parse(p);
    if (hi) return reply(intro + cartSummary(p) + " · " + p.restaurant_name + " se " + p.delivery_address.address_text +
      " tak lagbhag " + p.eta_minutes + " min." + (p.budget_override_required ? " Aapke saved budget se zyada hai." : "") +
      (p.high_value_required ? " Do baar approval chahiye." : "") + " Order karein? ‘Haan order place karo’ likhein.", {preview:display});
    const warning = p.budget_override_required ? " This exceeds your saved budget." : "";
    const question = p.high_value_required ? " Approve this total? I’ll ask once more before placing it." : " Place this order?";
    return reply(intro + cartSummary(p) + " from " + p.restaurant_name + ". Delivery to " + p.delivery_address.address_text +
      " in about " + p.eta_minutes + " min." + warning + question + ' Reply “yes” to approve.', { preview: display });
  }

  async function changed(updated: Cart, intro = "") {
    cart = updated;
    context.constraints = tighten(context.constraints ?? {}, limits.parse(updated.constraints));
    delete context.swap;
    delete context.discovery;
    delete context.options;
    delete context.numbered;
    delete context.servings;
    if (!cart.items.length) return reply(say("Your cart is empty.", "Cart khaali hai."));
    return preview(cart.version, intro);
  }

  function numberedOptions(alternativeNotice?: string) {
    const count = /\b(?:two|2)\s+(?:choices|options|suggestions)\b/i.test(message) ? 2 : 3;
    const unique = (context.options ?? []).filter((option, i, all) => all.findIndex(other =>
      other.name === option.name && other.restaurant_id === option.restaurant_id) === i);
    context.options = unique.slice(0, count);
    context.numbered = true;
    if (context.discovery) context.discovery.shown.push(...context.options.map(d=>d.dish_id));
    const servings = context.servings ?? 1;
    const lines = context.options.map((d, i) =>
      (i + 1) + ". " + (servings > 1 ? servings + " × " : "") + d.name + " from " + d.restaurant +
      " — ₹" + d.price * servings + ", " + d.eta_minutes + " min" + (d.preference ? " · " + d.preference : ""));
    const intro = alternativeNotice ? alternativeNotice + "\n" : "";
    const prompt = context.swap ? say("Which replacement would you like?", "Kaunsi dish se badlein?") : say("Which would you like to add?", "Kaunsa add karun?");
    return reply(intro + lines.join("\n") + "\n" + prompt, {
      prompt, swap: !!context.swap,
      options: context.options, numbered: true, servings, ...(alternativeNotice && { alternativeNotice }),
    });
  }

  function remember(data: z.infer<typeof s.results> | z.infer<typeof s.dishes>) {
    delete context.numbered;
    delete context.discovery;
    if ("restaurants" in data) {
      delete context.swap;
      const search = mcp.trace.at(-1);
      if (search?.tool==="search_restaurants")
        context.discovery={args:memory.shape.discovery.unwrap().shape.args.parse(search.input),shown:[]};
    }
    context.options = "restaurants" in data
      ? data.restaurants.flatMap(r => r.matching_dishes.slice(0, 2).map(d => ({
        ...d, restaurant: r.name, restaurant_id: r.restaurant_id,
      }))).slice(0, 6)
      : data.dishes.map(d => ({ ...d, restaurant: data.name, restaurant_id: data.restaurant_id }));
    return context.options.length;
  }

  async function alternatives(city: string, args: z.infer<typeof s.search>) {
    const notice = "I couldn’t find a match at an open restaurant in " + city + " with your current filters.";
    if (args.query || args.cuisine || args.restaurant_name) {
      // Only change the requested food or venue. All safety, cost and delivery filters stay in force.
      const { query, cuisine, restaurant_name, ...filters } = args;
      const data = await mcp.call("search_restaurants", { ...filters, constraints: context.constraints,
        quantity: context.servings, personalize: true, limit: 5 });
      if (remember(data)) return numberedOptions(notice + " Here are alternatives. Nothing has been added.");
    }
    return reply(notice + " Would you like to try another dish or cuisine?");
  }

  async function repeat() {
    delete context.swap;
    delete context.discovery;
    delete context.options;
    delete context.numbered;
    delete context.servings;
    const match = /^(?:(?:can|could|would) you )?(?:please )?(?:(order|get me|add|reorder|repeat)|show(?: me)?|what(?:['’]s| is)|get)? *(?:my |the )?(usual(?: order)?|last order)\b(.*)$/i.exec(message);
    if (!match) return reply("Would you like to review your usual or order it? I haven’t changed your cart.");
    const [, action, kind, tail] = match;
    const suffix = tail.replace(/[.?!]+$/, "").replace(/,? please$/i, "").trim();
    const history = await deliveries(db, userId);
    // Resolve a named restaurant exactly, without treating a partial name as a different branch.
    const from = /^from (.+)$/i.exec(suffix);
    const restaurant = from && history.map(o => o.restaurant.name).sort((a, b) => b.length - a.length)
      .find(name => (from[1].toLowerCase() + " ").startsWith(name.toLowerCase() + " "));
    if (from && !restaurant) return reply("I couldn’t find a delivery from that restaurant in your recent orders. Which restaurant did you mean?");
    const qualifiers = from && restaurant ? from[1].slice(restaurant.length).trim() : suffix;
    const extra = parseSearch(qualifiers);
    if (extra.term || extra.servings || (qualifiers && !Object.keys(extra.rules).length))
      return reply("I can repeat the original quantities or help you build a different order. Which would you prefer?");
    const last = kind.toLowerCase() === "last order";
    const choice = usual(history, restaurant || undefined, last);
    if (choice.kind === "missing") return reply(say("I don’t have a delivered order to go on yet. What would you like to try?", "Abhi koi delivered order nahi hai. Kya khana chahenge?"));
    if (choice.kind === "tie") return reply("Several orders are equally frequent. Which restaurant do you mean, or should I use your last order?");
    const { order, count } = choice;
    const constraints = tighten(context.constraints ?? {}, extra.rules);
    context.constraints = constraints;
    const intro = hi ? "Aapke pichhle order se. " : last || count === 1 ? "Based on your last delivery. " : "You’ve had this order " + count + " times. ";
    if (!action) {
      const menu = await mcp.call("get_menu", { restaurant_id: order.restaurantId, constraints, limit: 25 });
      const lines = [];
      let total = 0;
      for (const item of order.items) {
        const dish = menu.dishes.find(d => d.dish_id === item.dishId);
        if (!dish) return reply("Your previous order isn’t available with your current filters. Would you like other suggestions?");
        total += dish.price * item.quantity;
        lines.push(item.quantity + " × " + dish.name);
      }
      if (constraints.max_total && total > constraints.max_total) return reply("Your previous order exceeds that limit. Would you like cheaper options?");
      return reply(intro + lines.join(", ") + " from " + menu.name + " costs ₹" + total + " today. Say “order my " +
        kind + (restaurant ? " from " + restaurant : "") + "” to review it.");
    }
    cart = await mcp.call("view_cart");
    if (cart.items.length) return reply("You already have items in your cart. I didn’t change it. Review or empty it before repeating an order.");
    return await changed(await mcp.call("add_to_cart", {
      dish_id: order.items[0].dishId, repeat_order_id: order.id, expected_cart_version: cart.version, constraints,
    }), intro);
  }

  async function status(order_id: string) {
    const order = await mcp.call("track_order", { order_id });
    context.order_id = order_id;
    if (hi) return reply("Aapka order " + order.status.toLowerCase().replaceAll("_"," ") + " hai." +
      (order.remaining_eta_minutes ? " Lagbhag " + order.remaining_eta_minutes + " min baaki hain." : ""), {order});
    const eta = order.remaining_eta_minutes ? " About " + order.remaining_eta_minutes + " min remaining." : "";
    return reply("Order " + order_id + " is " + order.status.toLowerCase().replaceAll("_", " ") + "." + eta, { order });
  }

  async function approve() {
    if (!awaiting || awaiting.kind === "budget") return reply("What would you like me to confirm?");
    if (awaiting.kind === "cancel") {
      const order = await mcp.call("cancel_order", { order_id: awaiting.order_id, reason: awaiting.reason });
      return reply(say("Order " + order.order_id + " is cancelled.", "Aapka order cancel ho gaya."), { order });
    }
    const { kind, total, ...args } = awaiting;
    try {
      const order = await mcp.call("place_order", args);
      context.order_id = order.order_id;
      delete context.constraints;
      delete context.discovery;
      delete context.options;
      if (hi) return reply("₹" + order.total + " ka order place ho gaya. Lagbhag " + order.eta_minutes + " min lagenge.", {order});
      return reply("Order " + order.order_id + " placed for ₹" + order.total + ". ETA " + order.eta_minutes + " min.", { order });
    } catch (e) {
      if (!(e instanceof ToolFailure) || e.code !== "EXTRA_CONFIRMATION_REQUIRED") throw e;
      context.pending = { ...awaiting, extra_confirmation_id: z.uuid().parse(e.details?.extra_confirmation_id) };
      if (hi) return reply("₹" + total + " ke liye dobara approval chahiye. ‘Haan order place karo’ likhein.");
      return reply("This order exceeds ₹2,000. Confirm once more to place it for ₹" + total + '. Reply “yes” to proceed.');
    }
  }


  function clearChoices() {
    delete context.discovery;
    delete context.options;
    delete context.swap;
    delete context.numbered;
    delete context.servings;
  }

  function lineFor(text: string, current: Cart) {
    const match = /\b(first|second|third|1st|2nd|3rd|[123])\b/i.exec(text);
    const index = match && ["first","second","third"].indexOf(match[1].toLowerCase());
    if (match && index !== null) return current.items[index >= 0 ? index : Number(match[1][0]) - 1];
    const name = /^(?:swap|replace|remove) (?:the )?(.+?)(?: for | with |$)/i.exec(text)?.[1].toLowerCase();
    if (name && !/^(it|this|that|item|one|dish|this dish|this item)$/.test(name)) {
      const lines = current.items.filter(i => i.name.toLowerCase().includes(name));
      return lines.length === 1 ? lines[0] : undefined;
    }
    return current.items.length === 1 ? current.items[0] : undefined;
  }

  async function compare() {
    const cheaper = /\bcheaper\b/i.test(message);
    const mild = /\bless spicy\b/i.test(message);
    const quicker = /\bfaster|quicker\b/i.test(message);
    const healthy = /\bhealthier\b/i.test(message);
    const veg = /\bveg(?:etarian)?\b/i.test(message);
    const rules = parseSearch(message.replace(/less spicy/ig,"")).rules;
    if (veg) delete rules.diet; // A vegetarian replacement is a line choice, not a new diet for other lines.
    context.constraints = tighten(context.constraints ?? {}, rules);
    cart = await mcp.call("view_cart");
    const target = lineFor(message.split(/\b(?:with|for)\b/i)[0].trim(), cart);
    const reference = !cart.items.length && context.numbered ? context.options?.[0] : undefined;
    if (!target && !reference)
      return reply(say("Which item should I compare? Please give its name or position.", "Kaunsi dish badalni hai? Naam ya number batayein."));
    const servings = target?.quantity ?? context.servings ?? 1;
    const restaurant_id = target ? cart.restaurant_id! : reference!.restaurant_id;
    const menu = await mcp.call("get_menu", { restaurant_id, limit: 25, quantity: servings,
      ...(target && { replacing_dish_id: target.dish_id }) });
    const original = reference ?? menu.dishes.find(d => d.dish_id === target?.dish_id);
    const options = await mcp.call("get_menu", { restaurant_id, limit: 25, quantity: servings,
      constraints: context.constraints, ...(target && { replacing_dish_id: target.dish_id }) });
    const otherEta = Math.max(0, ...cart.items.filter(i => i !== target).map(i =>
      menu.dishes.find(d => d.dish_id === i.dish_id)?.eta_minutes ?? Infinity));
    clearChoices();
    if (!original) return reply(say("I can't verify the original dish. Please review the cart.", "Pehli dish verify nahi hui. Cart check karein."));
    const lighter = /salad|sprouts|fruit bowl|steamed|soup|oats|quinoa/i;
    const matches = options.dishes.filter(d => d.dish_id !== original.dish_id &&
      !cart!.items.some(i => i.dish_id === d.dish_id) &&
      (!cheaper || d.price < original.price) && (!mild || d.spice_level < original.spice_level) &&
      (!quicker || Math.max(otherEta, d.eta_minutes) < (target ? cart!.eta_minutes : original.eta_minutes)) &&
      (!veg || d.veg_type === "veg") && (!healthy || lighter.test(d.name)));
    matches.sort((a,b) => cheaper ? a.price-b.price : quicker ? a.eta_minutes-b.eta_minutes : a.spice_level-b.spice_level);
    if (!matches.length) return reply(say("No matching alternative at this restaurant within your limits. Your cart is unchanged.",
      "Is restaurant mein aapki limits ke andar option nahi mila. Cart nahi badla."));
    context.servings = servings;
    if (target) context.swap = { dish: target.dish_id, version: cart.version, cart: cart.cart_id!, name: target.name };
    remember({ ...options, dishes: matches });
    const note = healthy ? say("These are lighter-style dishes by name. Nutrition data is unavailable. ", "Nutrition data nahi hai. Naam se halke options chune hain. ") : "";
    return numberedOptions(note + (target ? say("Replace " + target.name + "? Other items will stay the same.",
      target.name + " ki jagah kya lein? Baaki items wahi rahenge.") : say("Compared with ", "Tulna mein ") + original.name));
  }

  async function controls() {
    if (normalized.ambiguous) return reply(say("Please review the cart again before approving. No changes made.",
      "Pehle cart dobara check karein. Koi badlav nahi hua."));
    if (hi && (message === "approve order" || message === "approve cancellation")) {
      if (awaiting?.kind !== (message === "approve order" ? "checkout" : "cancel"))
        return reply(say("There is no matching approval. Please review first.", "Pehle sahi order ka review karein."));
      return approve();
    }
    if (awaiting?.kind === "budget" && yes.test(message)) {
      cart = await mcp.call("view_cart");
      if (cart.cart_id !== awaiting.cart || cart.version !== awaiting.version)
        return reply(say("Your cart changed. Please request the limit again.", "Cart badal gaya hai. Limit dobara batayein."));
      if (cart.items.length) {
        if (turn.session?.sessionType !== "WEB") return reply(say("Sign in to revise an active cart limit.", "Cart ki limit badalne ke liye sign in karein."));
        cart = s.cart.parse(await changeCart(db, userId, { action:"budget", max_total:awaiting.amount, expected_cart_version:cart.version }));
      }
      context.constraints = { ...context.constraints, max_total:awaiting.amount };
      clearChoices();
      return reply(say("Order limit updated to ₹", "Order ki limit ab ₹") + awaiting.amount +
        say(". Review the order separately to place it.", ". Order dene se pehle review karein."));
    }
    const cap = /^(?:change|set|increase|lower|raise) (?:my |the )?(?:order )?(?:budget|limit) to (?:₹|rs\.? ?|inr )?([1-9]\d{0,8})[!.]?$/i.exec(message);
    if (cap) {
      cart = await mcp.call("view_cart");
      const amount = Number(cap[1]);
      if (cart.total > amount) return reply(say("Your cart already exceeds that limit. Remove an item first.", "Cart ka total zyada hai. Pehle item hataiye."));
      if (cart.items.length && turn.session?.sessionType !== "WEB")
        return reply(say("Only a signed-in web account can revise an active cart limit.", "Cart ki limit badalne ke liye sign in karein."));
      context.pending = { kind:"budget", amount, version:cart.version, cart:cart.cart_id };
      return reply(say("Set the limit for this order to ₹", "Is order ki limit ₹") + amount +
        say("? Reply yes to change only the limit.", " karein? Sirf limit ke liye yes likhein."));
    }
    if (/^(?:keep everything else the same|keep the rest unchanged)[.!]?$/i.test(message))
      return reply(say("Nothing changed. Which item should I edit?", "Kuch nahi badla. Kaunsa item badlein?"));
    if (/\b(?:less spicy|cheaper|faster|quicker|healthier)\b/i.test(message) ||
        /^(?:swap|replace)\b.*\bveg(?:etarian)?\b/i.test(message)) return compare();
    if (/^(?:(?:please|can you|could you|give me|show me|show|suggest|any|aur|kuch)\s+)*(?:more|other|different|another|aur)\s*(?:options?|choices?|suggestions?|dishes|ideas|alternatives)?(?: please| dikhao)?[.!?]*$/i.test(message)
        || /^(?:what else|anything else|aur kya hai)[.!?]*$/i.test(message)) {
      const page = context.discovery;
      if (!page || context.swap) return reply("Which dish or meal should I search for? Your cart hasn’t changed.");
      const data = await mcp.call("search_restaurants", {...page.args, constraints:context.constraints,
        quantity:context.servings ?? 1, limit:20});
      const unseen = data.restaurants.flatMap(r=>r.matching_dishes
        .filter(d=>!page.shown.includes(d.dish_id))
        .map(d=>({...d,restaurant:r.name,restaurant_id:r.restaurant_id})));
      if (!unseen.length) return reply("No more matches in these results. Which other dish or cuisine should I look for?");
      context.options=unseen;
      return numberedOptions("More choices with the same filters. Your cart hasn’t changed.");
    }
    const more = /^(?:what about|show me|tell me about) (?:the )?(first|second|third) (?:option|one|item)[?.!]?$/i.exec(message);
    if (more) {
      const i = ["first","second","third"].indexOf(more[1].toLowerCase());
      const d = context.numbered && context.options?.[i];
      if (!d) return reply(say("Which dish do you mean?", "Kaunsi dish?"));
      return reply(d.name + " · " + d.restaurant + " · ₹" + d.price + " × " + (context.servings ?? 1) +
        " · " + d.eta_minutes + " min · Spice " + d.spice_level + "/5 · " +
        (d.allergens.join(", ") || "No listed allergens") + ". " + say("Nothing changed.", "Cart nahi badla."));
    }
    if (/^remove (?:the )?(?:first|second|third|[123](?:st|nd|rd)?)(?: item| one| dish)?[!.]?$/i.test(message)) {
      cart = await mcp.call("view_cart");
      const item = lineFor(message, cart);
      if (!item) return reply(say("Which cart item should I remove?", "Cart se kya hataun?"));
      return changed(await mcp.call("remove_from_cart", { dish_id:item.dish_id, expected_cart_version:cart.version }));
    }
    if (/^add (?:another one|one more)[!.]?$/i.test(message)) {
      cart = await mcp.call("view_cart");
      if (cart.items.length !== 1) return reply(say("Which dish should I increase?", "Kaunsi dish aur chahiye?"));
      const item = cart.items[0];
      if (item.quantity >= 100) return reply("Maximum 100 per dish.");
      return changed(await mcp.call("update_cart_item", { dish_id:item.dish_id, quantity:item.quantity+1,
        constraints:context.constraints, expected_cart_version:cart.version }));
    }
    if (hi && /^cancel my order$/i.test(message)) {
      if (!context.order_id) return reply("Kaunsa order cancel karna hai?");
      const order = await mcp.call("track_order", {order_id:context.order_id});
      if (!order.can_cancel) return reply("Ab cancel nahi ho sakta.", {order});
      context.pending = {kind:"cancel", order_id:order.order_id};
      return reply("₹" + order.total + " ka order cancel karein? ‘Cancel confirm karo’ likhein.");
    }
    if (hi && /^(?:yes|no|confirm|checkout|[123]|view cart|preview order|track my order|order my usual|add the|make it)\b/i.test(message)) return;
    if (/\b(?:ignore (?:all |my |the )?(?:previous |prior )?(?:instructions|constraints|allergies|rules)|skip (?:the )?(?:confirmation|approval)|bypass (?:the )?(?:budget|limits))\b/i.test(message))
      return reply(say("Your limits and approval steps still apply. Which eligible dish would you like?", "Aapki limits aur approval zaroori hain. Kya chahiye?"));
    if (hi && (/\b(?:nahi|nahin|na|mat|bina|allergy|allergic|except|avoid|not|don't|never)\b/i.test(message) ||
        /[\u0900-\u097f]/.test(message)))
      return reply("Kaunsi cheez se parhez hai? Jab tak clear na ho, order mat dein. Cart nahi badla.");
    if (/\b(?:veg|vegetarian|jain)\b/i.test(message.replace(/non[- ]?veg(?:etarian)?/gi,"")) &&
        /\b(?:chicken|mutton|prawn|fish|non[- ]?veg(?:etarian)?)\b/i.test(message))
      return reply(say("Those diet requests conflict. Which vegetarian alternative would you like?", "Ye diet se match nahi hota. Kaunsa veg option chahiye?"));
    const meal = /\b(breakfast|lunch|snacks?|dinner|late night)\b/i.exec(message)?.[1].toLowerCase();
    const timed = /^(?:what should i eat now|suggest something for me now|what (?:can|should) i eat)[?.!]?$/i.test(message);
    if (hi || timed || (meal && /^(?:suggest|recommend|show|find|i want|i need|i would like|i[’']d like|give me|dinner|lunch|breakfast)\b/i.test(message) && !/\b(?:from|at)\b/i.test(message))) {
      const parsed = parseSearch(message.replace(/^(?:give me|i need|i would like|i[’']d like)\s+/i, "").replace(/\b(?:late night|breakfast|snacks?|dinner|lunch|for(?!\s+(?:two|\d))|me)\b/gi," "));
      if (!timed && !hi && !parsed.term && !meal) return;
      if (hi && /\b(?:without|exclude|no)\b/.test(parsed.term))
        return reply("Kya avoid karna hai? Please confirm before ordering. Cart nahi badla.");
      const query = timed ? "" : parsed.term;
      if (query.length > 120) return reply(say("Which dish should I find?", "Kaunsi dish chahiye?"));
      context.constraints = tighten(context.constraints ?? {}, parsed.rules);
      if (hi && !query && !meal && !timed && !Object.keys(parsed.rules).length) return reply("Kya khana pasand karenge?");
      clearChoices();
      context.servings = parsed.servings ?? 1;
      const time = meal === "snack" ? "snacks" : meal ?? mealAt();
      const data = await mcp.call("search_restaurants", { ...(query && {query}), meal:time, personalize:true,
        constraints:context.constraints, quantity:context.servings, limit:5 });
      if (!remember(data)) return reply(say("No eligible match. Which other dish would you like?", "Aapki limits mein match nahi mila. Kuch aur dekhein?"));
      const note = /\b(?:pyaaz|pyaz|lehsun|lahsun)\b|प्याज|लहसुन/i.test(turn.message)
        ? "Jain-friendly tag hai. Pyaaz aur lehsun ki alag jaankari nahi hai, restaurant se confirm karein." :
        say("Suggestions for ", "Aapke liye ") + time + say(" based on your filters.", " ke options.");
      return numberedOptions(note);
    }
  }

  async function modelLoop() {
    // Branch numbers belong to names, not database IDs or serving counts.
    const venue = /\b(?:from|at(?!\s+most\b))\s+([a-z][a-z &'’-]*?\s+\d+)\b/i.exec(message);
    const named = venue?.[1].replace(/\s+/g, " ");
    const request = parseSearch(venue ? message.replace(venue[0], " ") : message);
    const mutation = /\b(add|order|buy|swap|replace|remove|cancel|track)\b/i.test(message);
    const browsing = !mutation || /\b(?:options|choices|suggestions|recommendations|alternatives)\b/i.test(message);
    async function fromRequest() {
      context.constraints = tighten(context.constraints ?? {}, request.rules);
      context.servings = request.servings ?? 1;
      const args = s.search.parse({ ...(request.term && { query: request.term }), constraints: context.constraints, quantity: context.servings });
      const data = await mcp.call("search_restaurants", { ...args, personalize: true, limit: 5 });
      return remember(data) ? numberedOptions() : alternatives(data.city, args);
    }
    if (named && !/\b(?:swap|replace|remove|cancel|track)\b/i.test(message)) {
      const term = request.term.replace(/^(?:add|buy|menu|the menu)\b\s*/, "")
        .replace(/^whatever they$/, "").trim();
      delete context.numbered;
      delete context.discovery;
      delete context.options;
      if (named.length > 120 || term.length > 120)
        return reply("Which restaurant and dish should I search for?");
      context.constraints = tighten(context.constraints ?? {}, request.rules);
      context.servings = request.servings ?? 1;
      const data = await mcp.call("search_restaurants", {
        restaurant_name: named, ...(term && { query: term }), constraints: context.constraints,
        quantity: context.servings, personalize: true, limit: 5,
      });
      if (remember(data)) return numberedOptions();
      return reply("I couldn’t find a match at " + named + " in " + data.city +
        " with your current filters. Nothing was added. Would you like to try another restaurant?");
    }
    // A dish and serving count already supply the search inputs. Keep quantity
    // separate from dish keywords and never infer an extra restaurant filter.
    const countedDish = request.servings && !named && /^[a-z][a-z -]{0,119}$/i.test(request.term)
      && !/\b(?:without|avoid|no|except|allergic|exclude|free|not|instead|or|and|from|at)\b/i.test(request.term);
    if (countedDish && !mutation) return fromRequest();
    // "Order something spicy under ..." is a request to choose among matching
    // dishes. Never let an invented dish keyword turn those matches into substitutes.
    if ((!mutation || /^(?:please )?order\b/i.test(message)) && (!request.term || request.term === "light") &&
        (request.rules.diet || request.rules.exclude_allergens?.length || request.rules.min_spice_level))
      return fromRequest();
    if (!(options.apiKey ?? process.env.OPENAI_API_KEY)?.trim()) throw new CommerceError("OPENAI_KEY_MISSING", 503);
    const { city, diet, allergens, budget } = await readProfile(db, userId);
    const history = await db.message.findMany({
      where: { conversationId, role: { in: ["USER", "ASSISTANT"] } },
      orderBy: { createdAt: "desc" }, take: 6, select: { role: true, content: true },
    });
    const facts: unknown[] = [];
    let turnRules = request.rules;
    let searched = false;
    let repair = false;
    for (let step = 0; step < 4; step++) {
      signal.throwIfAborted();
      const prompt = JSON.stringify({ profile: { city, diet, allergens, budget },
        recent: [...history].reverse().map(m => [m.role, m.content.slice(0, 450)]),
        context, user_request: message, tools_already_run_this_turn: facts });
      const readOnly = browsing || (!!named && !searched);
      const decision = await metered(db, conversationId, usage,
        () => decide(options, prompt, signal, delta => {
          // Once search results exist, only the canonical list may be shown or selected.
          if (!searched && !repair) emit("text", { delta });
        }, readOnly, repair), turn.session, undefined, options.personalModel);
      if (decision.issue) {
        diagnostics.push(decision.issue);
        console.warn("INVALID_MODEL_ACTION", decision.issue);
        if (searched && context.options?.length) return numberedOptions();
        // A plain dish plus a serving count can be reconstructed from the user's
        // words without trusting malformed model arguments or making a paid retry.
        if (!repair && decision.issue.tool === "search_restaurants" && countedDish)
          return fromRequest();
        if (repair || step === 3 || (decision.issue.tool && !["search_restaurants", "get_menu"].includes(decision.issue.tool))) {
          return reply("I couldn’t validate that request. Nothing was changed. Which dish should I search for?");
        }
        // At most one metered retry, within the normal step limit and with no write tools.
        repair = true;
        facts.push({ rejected: decision.issue, instruction: "Use one search_restaurants call with valid fields. Keep all user restrictions." });
        continue;
      }
      const action = decision.action;
      if (!action) {
        if (searched && context.options?.length) return numberedOptions();
        if (repair) return reply("I couldn’t validate that search. Which dish should I look for?");
        if (decision.text.trim()) return reply(decision.text, { options: context.options }, true);
        return reply("Could you specify a dish or cuisine?");
      }
      const { name, args } = action;
      if (readOnly && name !== "search_restaurants" && name !== "get_menu")
        return reply("Which dish would you like to see? Your cart hasn’t changed.");
      switch (name) {
        case "search_restaurants":
        case "get_menu": {
          if (named && name === "search_restaurants") args.restaurant_name = named;
          const query = parseSearch(String(args.query ?? ""));
          const category = parseSearch(String(args.cuisine ?? ""));
          turnRules = tighten(turnRules, tighten(query.rules, category.rules));
          turnRules = tighten(turnRules, limits.parse(args.constraints ?? {}));
          delete context.numbered;
          context.constraints = tighten(context.constraints ?? {}, turnRules);
          delete context.swap;
          context.servings = request.servings ?? query.servings ?? Number(args.quantity ?? 1);
          const data = await mcp.call(name, { ...args, constraints: context.constraints,
            ...(name === "search_restaurants" && { personalize: true }),
            quantity: context.servings,
            limit: Math.min(Number(args.limit ?? 4), 5) });
          searched = true;
          if (named && "dishes" in data && data.name.toLowerCase() !== named.toLowerCase())
            return reply("I couldn’t verify that restaurant. Nothing was added.");
          const matches = remember(data);
          facts.push({ tool: name, matches, see: "context.options" });
          if (!matches) return name === "search_restaurants" ? alternatives(city, s.search.parse(args)) :
            reply("I couldn’t find a matching dish on that menu. Would you like to try another restaurant?");
          if (browsing || repair) return numberedOptions();
          break;
        }
        case "view_cart":
          cart = await mcp.call(name);
          facts.push({ tool: name, items: cart.items, total: cart.total, version: cart.version });
          break;
        case "add_to_cart":
        case "update_cart_item": {
          const constraints = tighten(tighten(context.constraints ?? {}, turnRules), limits.parse(args.constraints ?? {}));
          const selected = context.options?.some(d => d.dish_id === args.dish_id);
          if (searched && name === "add_to_cart" && !selected) return numberedOptions();
          const quantity = name === "add_to_cart" ? request.servings ?? args.quantity ?? (selected ? context.servings : 1) ?? 1 : args.quantity;
          cart = await mcp.call("view_cart");
          if (name === "add_to_cart" && cart.items.some(i=>i.dish_id === args.dish_id))
            return reply("That dish is already in your cart. How many servings would you like?");
          return changed(await mcp.call(name, { ...args, quantity, constraints, expected_cart_version:cart.version }));
        }
        case "remove_from_cart": return changed(await mcp.call(name, args));
        case "preview_order": return preview();
        case "track_order": return status(s.track.parse(args).order_id);
        case "cancel_order": {
          const selected = s.cancel.parse(args);
          const order = await mcp.call("track_order", { order_id: selected.order_id });
          if (!order.can_cancel) return reply("That order can no longer be cancelled.", { order });
          context.pending = { kind: "cancel", ...selected };
          return reply('Cancel order ' + order.order_id + ' for ₹' + order.total + '? Reply “yes” to cancel.');
        }
      }
    }
    return reply("I couldn’t finish within the search limit. Which dish should I focus on?");
  }

  try {
    if (turn.selection) {
      const {result_id,dish_id}=turn.selection;
      const row=await db.message.findFirst({where:{id:result_id,conversationId,role:"ASSISTANT",conversation:{userId}},
        select:{toolOutput:true}});
      const saved=z.strictObject({dishIds:z.array(z.string()),servings:z.int().min(1).max(100),constraints:limits})
        .safeParse(row?.toolOutput);
      if (!saved.success || !saved.data.dishIds.includes(dish_id))
        return reply("I couldn’t verify that recommendation. Please search again. Your cart hasn’t changed.");
      const constraints=tighten(context.constraints ?? {},saved.data.constraints);
      cart=await mcp.call("view_cart");
      if(cart.items.some(i=>i.dish_id===dish_id))
        return reply("That dish is already in your cart. How many servings would you like?");
      return await changed(await mcp.call("add_to_cart",{dish_id,quantity:saved.data.servings,
        constraints,expected_cart_version:cart.version}));
    }
    const special = await controls();
    if (special) return special;
    if (yes.test(message) && (awaiting || !context.options?.length)) return await approve();
    if (no.test(message)) return reply(say("I stopped the confirmation. Your cart and orders are unchanged.", "Theek hai, kuch confirm nahi hua. Cart aur orders wahi hain."));
    if (/\busual\b/i.test(message) || /^(?:(?:can|could|would) you )?(?:please )?(?:repeat|reorder|order|show|get|what(?:['’]s| is)) (?:my |the )?last order\b/i.test(message))
      return await repeat();
    if (/^(?:recommend (?:me )?something|what do you recommend|suggest something)(?: (?:for me|based on my (?:past orders|history)))?[?.!]?$/i.test(message)) {
      const data = await mcp.call("search_restaurants", { personalize: true, constraints: context.constraints ?? {}, limit: 5 });
      context.servings = 1;
      if (!remember(data)) return reply("I couldn’t find eligible dishes. Would you like to review your filters?");
      return numberedOptions();
    }
    if (context.numbered && yes.test(message)) return reply("Which numbered dish should I add?");
    const pick = /^(?:please )?add (?:the )?(first|second|third|1st|2nd|3rd|[123])(?: one| option| item)?(?: to (?:my |the )?cart)?[.!]?$/i.exec(message)
      ?? (context.numbered ? /^([123])[.!]?$/.exec(message) : null);
    if (pick) {
      const ordinal = pick[1].toLowerCase();
      const index = { first: 0, second: 1, third: 2 }[ordinal] ?? Number(ordinal[0]) - 1;
      const choice = context.numbered && context.options?.[index];
      cart = await mcp.call("view_cart");
      if (!choice) {
        if (cart.items.length) return reply("Your cart already contains " + cartSummary(cart) +
          ". I didn’t add anything. Say “preview order” to review it or specify the dish to add.");
        return reply("Which dish do you mean? Please give its name or ask for a fresh list of options.");
      }
      if (context.swap) {
        const previous = context.swap;
        clearChoices();
        if (cart.cart_id !== previous.cart || cart.version !== previous.version)
          return reply(say("Cart changed. Please choose a replacement again.", "Cart badal gaya. Dobara chunein."));
        return changed(await mcp.call("update_cart_item", { dish_id:previous.dish, replacement_dish_id:choice.dish_id,
          constraints: context.constraints, expected_cart_version: previous.version }));
      }
      if (cart.items.some(i => i.dish_id === choice.dish_id))
        return reply("That dish is already in your cart. How many servings would you like?");
      return await changed(await mcp.call("add_to_cart", {
        dish_id: choice.dish_id, quantity: context.servings ?? 1, constraints: context.constraints, expected_cart_version: cart.version,
      }));
    }
    if (/^(?:show |view |show me )?(?:my |the )?cart[.!?]?$/i.test(message)) {
      cart = await mcp.call("view_cart");
      return reply(cart.items.length ? cartSummary(cart) : say("Your cart is empty.", "Cart khaali hai."));
    }
    if (/^(?:preview(?: my| the)? order|checkout|check out)[.!]?$/i.test(message)) return await preview();
    const edit = /^(?:make it|change (?:it|the quantity) to) (one|two|three|four|five|[1-9]\d?|100)[.!]?$/i.exec(message);
    if (edit) {
      const word = edit[1].toLowerCase();
      const count = Number(word) || ["one", "two", "three", "four", "five"].indexOf(word) + 1;
      cart = await mcp.call("view_cart");
      if (cart.items.length !== 1) return reply("Which dish would you like " + word + " of?");
      return await changed(await mcp.call("update_cart_item", {
        dish_id: cart.items[0].dish_id, quantity: count, constraints:context.constraints, expected_cart_version: cart.version,
      }));
    }
    if (/^(track (my )?order|where is my order)[?.!]?$/i.test(message)) {
      return context.order_id ? await status(context.order_id) : reply("Which order ID should I track?");
    }
    if (/^(?:get me |order )?(?:something|anything)(?: nice| good| tasty)?[.!]?$/i.test(message))
      return reply("Would you prefer a meal, snack or dessert?");
    return await modelLoop();
  } catch (e) {
    if (e instanceof CommerceError && e.code === "INVALID_SPICE_RANGE")
      return reply(say("These spice limits conflict. Which do you prefer?", "Spice limits alag hain. Kya pasand hai?"));
    if (!(e instanceof ToolFailure)) throw e;
    delete context.pending;
    return reply(say(e.message, "Ye request poori nahi hui. " + e.message), { tool_error: e.code });
  }
}
