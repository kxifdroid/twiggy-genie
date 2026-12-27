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
  z.object({ kind: z.literal("checkout"), confirmation_id: z.uuid(), total: z.int(),
    accept_budget_override: z.boolean(), extra_confirmation_id: z.uuid().optional() }),
  z.object({ kind: z.literal("cancel"), order_id: z.uuid(), reason: z.string().optional() }),
]);
export const memory = z.object({
  pending: pending.optional(), order_id: z.uuid().optional(), constraints: limits.optional(),
  numbered: z.boolean().optional(),
  servings: z.int().min(1).max(100).optional(),
  options: z.array(s.dishes.shape.dishes.element.extend({ restaurant: z.string(), restaurant_id: z.string() })).optional(),
});
type Context = z.infer<typeof memory>;
type Cart = z.infer<typeof s.cart>;
type Turn = {
  db: Database; userId: string; conversationId: string; message: string; context: Context;
  mcp: GenieMcp; options: ModelOptions; signal: AbortSignal; emit: Emit; usage: Usage;
};
const yes = /^(yes(?:,? (?:please|place (?:it|the order)|confirm))?|confirm|place (?:it|the order)|go ahead)[.!]?$/i;
const no = /^(no|no thanks|nevermind|never mind|stop)[.!]?$/i;
const cartSummary = (c: Cart) => c.items.map(i => i.quantity + " × " + i.name).join(", ") + " — ₹" + c.total;

export async function respond(turn: Turn) {
  const { context, message, mcp, emit, db, conversationId, userId, signal, usage, options } = turn;
  const awaiting = context.pending;
  delete context.pending;
  const diagnostics: ActionIssue[] = [];
  let cart: Cart | undefined;
  function reply(text: string, extra: Record<string, unknown> = {}, streamed = false) {
    if (!streamed) emit("text", { delta: text });
    return { reply: text, cart, ...(diagnostics.length && { diagnostics }), ...extra };
  }

  async function preview(version?: number, intro = "") {
    const p = await mcp.call("preview_order", version ? { expected_cart_version: version } : {});
    context.pending = { kind: "checkout", confirmation_id: p.confirmation_id, total: p.total,
      accept_budget_override: p.budget_override_required };
    const { confirmation_id: _privateId, ...display } = p;
    cart = s.cart.strip().parse(p);
    const warning = p.budget_override_required ? " This exceeds your saved budget." : "";
    const question = p.high_value_required ? " Approve this total? I’ll ask once more before placing it." : " Place this order?";
    return reply(intro + cartSummary(p) + " from " + p.restaurant_name + ". Delivery to " + p.delivery_address.address_text +
      " in about " + p.eta_minutes + " min." + warning + question + ' Reply “yes” to approve.', { preview: display });
  }

  async function changed(updated: Cart, intro = "") {
    cart = updated;
    context.constraints = limits.parse(updated.constraints);
    delete context.options;
    delete context.numbered;
    delete context.servings;
    if (!cart.items.length) return reply("Your cart is empty.");
    return preview(cart.version, intro);
  }

  function numberedOptions(alternativeNotice?: string) {
    const count = /\b(?:two|2)\s+(?:choices|options|suggestions)\b/i.test(message) ? 2 : 3;
    const unique = (context.options ?? []).filter((option, i, all) => all.findIndex(other =>
      other.name === option.name && other.restaurant_id === option.restaurant_id) === i);
    context.options = unique.slice(0, count);
    context.numbered = true;
    const servings = context.servings ?? 1;
    const lines = context.options.map((d, i) =>
      (i + 1) + ". " + (servings > 1 ? servings + " × " : "") + d.name + " from " + d.restaurant +
      " — ₹" + d.price * servings + ", " + d.eta_minutes + " min" + (d.preference ? " · " + d.preference : ""));
    const intro = alternativeNotice ? alternativeNotice + "\n" : "";
    return reply(intro + lines.join("\n") + "\nWhich would you like to add?", {
      options: context.options, numbered: true, servings, ...(alternativeNotice && { alternativeNotice }),
    });
  }

  function remember(data: z.infer<typeof s.results> | z.infer<typeof s.dishes>) {
    delete context.numbered;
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
    if (choice.kind === "missing") return reply("I don’t have a delivered order to go on yet. What would you like to try?");
    if (choice.kind === "tie") return reply("Several orders are equally frequent. Which restaurant do you mean, or should I use your last order?");
    const { order, count } = choice;
    const constraints = tighten(context.constraints ?? {}, extra.rules);
    context.constraints = constraints;
    const intro = last || count === 1 ? "Based on your last delivery. " : "You’ve had this order " + count + " times. ";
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
    const eta = order.remaining_eta_minutes ? " About " + order.remaining_eta_minutes + " min remaining." : "";
    return reply("Order " + order_id + " is " + order.status.toLowerCase().replaceAll("_", " ") + "." + eta, { order });
  }

  async function approve() {
    if (!awaiting) return reply("What would you like me to confirm?");
    if (awaiting.kind === "cancel") {
      const order = await mcp.call("cancel_order", { order_id: awaiting.order_id, reason: awaiting.reason });
      return reply("Order " + order.order_id + " is cancelled.", { order });
    }
    const { kind, total, ...args } = awaiting;
    try {
      const order = await mcp.call("place_order", args);
      context.order_id = order.order_id;
      delete context.constraints;
      delete context.options;
      return reply("Order " + order.order_id + " placed for ₹" + order.total + ". ETA " + order.eta_minutes + " min.", { order });
    } catch (e) {
      if (!(e instanceof ToolFailure) || e.code !== "EXTRA_CONFIRMATION_REQUIRED") throw e;
      context.pending = { ...awaiting, extra_confirmation_id: z.uuid().parse(e.details?.extra_confirmation_id) };
      return reply("This order exceeds ₹2,000. Confirm once more to place it for ₹" + total + '. Reply “yes” to proceed.');
    }
  }

  async function modelLoop() {
    // Branch numbers belong to names, not database IDs or serving counts.
    const venue = /\b(?:from|at(?!\s+most\b))\s+([a-z][a-z &'’-]*?\s+\d+)\b/i.exec(message);
    const named = venue?.[1].replace(/\s+/g, " ");
    const request = parseSearch(venue ? message.replace(venue[0], " ") : message);
    const mutation = /\b(add|order|buy|swap|replace|remove|cancel|track)\b/i.test(message);
    const browsing = !mutation && /\b(show|find|suggest|recommend|options|choices|recommendations)\b/i.test(message);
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
        }, readOnly, repair));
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
      switch (name) {
        case "search_restaurants":
        case "get_menu": {
          if (named && name === "search_restaurants") args.restaurant_name = named;
          const query = parseSearch(String(args.query ?? ""));
          const category = parseSearch(String(args.cuisine ?? ""));
          turnRules = tighten(turnRules, tighten(query.rules, category.rules));
          turnRules = tighten(turnRules, limits.parse(args.constraints ?? {}));
          delete context.numbered;
          context.constraints = name === "get_menu" || repair ? tighten(context.constraints ?? {}, turnRules) : turnRules;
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
          return changed(await mcp.call(name, { ...args, quantity, constraints }));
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
    if (yes.test(message) && (awaiting || !context.options?.length)) return await approve();
    if (no.test(message) && awaiting) return reply("I stopped the confirmation. Your cart and orders are unchanged.");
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
      if (cart.items.some(i => i.dish_id === choice.dish_id))
        return reply("That dish is already in your cart. How many servings would you like?");
      return await changed(await mcp.call("add_to_cart", {
        dish_id: choice.dish_id, quantity: context.servings ?? 1, constraints: context.constraints, expected_cart_version: cart.version,
      }));
    }
    if (/^(?:show |view |show me )?(?:my |the )?cart[.!?]?$/i.test(message)) {
      cart = await mcp.call("view_cart");
      return reply(cart.items.length ? cartSummary(cart) : "Your cart is empty.");
    }
    if (/^(?:preview(?: my| the)? order|checkout|check out)[.!]?$/i.test(message)) return await preview();
    const edit = /^(?:make it|change (?:it|the quantity) to) (one|two|three|four|five|[1-9]\d?|100)[.!]?$/i.exec(message);
    if (edit) {
      const word = edit[1].toLowerCase();
      const count = Number(word) || ["one", "two", "three", "four", "five"].indexOf(word) + 1;
      cart = await mcp.call("view_cart");
      if (cart.items.length !== 1) return reply("Which dish would you like " + word + " of?");
      return await changed(await mcp.call("update_cart_item", {
        dish_id: cart.items[0].dish_id, quantity: count, expected_cart_version: cart.version,
      }));
    }
    if (/^(track (my )?order|where is my order)[?.!]?$/i.test(message)) {
      return context.order_id ? await status(context.order_id) : reply("Which order ID should I track?");
    }
    if (/^(?:get me |order )?(?:something|anything)(?: nice| good| tasty)?[.!]?$/i.test(message))
      return reply("Would you prefer a meal, snack or dessert?");
    return await modelLoop();
  } catch (e) {
    if (!(e instanceof ToolFailure)) throw e;
    delete context.pending;
    return reply(e.message, { tool_error: e.code });
  }
}
