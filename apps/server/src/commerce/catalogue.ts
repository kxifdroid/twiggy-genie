import { z } from "zod";
import type { Database } from "../db.ts";
import { profile } from "../profile.ts";
import { checkStore, CommerceError, limits, tighten, travelMinutes, violation } from "./rules.ts";
import { customerFor, activeCart } from "./cart.ts";
import { cuisineName, keywords, matchesKeywords, parseSearch } from "./search.ts";
import { deliveries, preferences } from "./preferences.ts";
import { mealRank, meals } from "../../../meal.ts";
import { weather } from "./weather.ts";

const text = z.string().trim().min(1).max(120);
const number = z.coerce.number().int().min(1).max(2147483647);
const spice = z.coerce.number().int().min(0).max(5);
const filters = z.strictObject({
  replacing_dish_id: z.string().optional(), meal: z.enum(meals).optional(),
  query: text.optional(), restaurant_name: text.optional(), cuisine: text.optional(),
  city: profile.shape.city.optional(), min_rating: z.coerce.number().min(0).max(5).optional(),
  max_price: number.optional(), quantity: number.max(100).default(1),
  diet: limits.shape.diet, exclude_allergens: z.union([text, z.array(text)])
    .transform(v => Array.isArray(v) ? v : v.split(",")).pipe(limits.shape.exclude_allergens.unwrap()).optional(),
  max_total: number.optional(), max_eta_minutes: number.optional(),
  min_spice_level: spice.optional(), max_spice_level: spice.optional(),
  limit: number.max(25).optional(),
});

// Never select restaurant descriptions for ingestion into an assistant.
const storeFields = { id: true, city: true, isOpen: true, name: true,
  lat: true, lng: true, rating: true, cuisine: true } as const;

export async function catalogue(db: Database, userId: string, raw: unknown, id?: string, personalize = false) {
  const { query, restaurant_name, cuisine, city, min_rating, max_price, quantity: count, limit, replacing_dish_id, meal, ...extra } = filters.parse(raw);
  const [customer, cart, history] = await Promise.all([
    customerFor(db, userId), activeCart(db, userId), personalize ? deliveries(db, userId) : [],
  ]);
  if (city && city !== customer.profile.city) throw new CommerceError("CITY_MISMATCH");
  const parsed = parseSearch(query ?? "");
  const category = parseSearch(cuisine ?? "");
  const categoryFilter = category.term || (Object.keys(category.rules).length ? undefined : cuisine);
  const quantity = Math.max(count, parsed.servings ?? 1);
  const rules = tighten(tighten(limits.parse(cart?.constraints ?? {}), extra), tighten(parsed.rules, category.rules));
  if (replacing_dish_id && (!id || cart?.restaurantId !== id || !cart.items.some(i => i.dishId === replacing_dish_id)))
    throw new CommerceError("CART_CHANGED");
  const subtotal = cart?.items.reduce((sum, i) => sum + (i.dishId === replacing_dish_id ? 0 : i.quantity * i.dish.price), 0) ?? 0;
  const stores = await db.restaurant.findMany({
    where: {
      ...(id ? { id } : { city: customer.profile.city, isOpen: true }),
      ...(restaurant_name && { name: /\d$/.test(restaurant_name)
        ? { equals: restaurant_name, mode: "insensitive" } : { contains: restaurant_name, mode: "insensitive" } }),
      ...(categoryFilter && { cuisine: { equals: cuisineName(categoryFilter), mode: "insensitive" } }),
      rating: { gte: min_rating },
    },
    select: { ...storeFields, dishes: {
      where: { price: { lte: max_price } }, orderBy: [{ rating: "desc" }, { id: "asc" }],
    } },
    orderBy: [{ rating: "desc" }, { id: "asc" }],
  });
  if (id && !stores.length) throw new CommerceError("RESTAURANT_NOT_FOUND", 404);
  const term = query?.toLowerCase();
  const words = keywords(parsed.term);
  // Both passes run over the very same eligible set, including cart limits.
  const eligible = stores.map(r => {
    checkStore(r, customer);
    const travel = travelMinutes(r, customer.address);
    const matching_dishes = r.dishes.flatMap(d => {
      const eta = travel + d.prepMinutes;
      const amount = quantity * d.price + (cart?.restaurantId === r.id ? subtotal : 0);
      if (violation(d, customer.profile, rules, eta) || (rules.max_total && amount > rules.max_total)) return [];
      return [{ dish_id: d.id, name: d.name, price: d.price, rating: Number(d.rating),
        veg_type: d.vegType, jain_friendly: d.jainFriendly, allergens: d.allergens,
        spice_level: d.spiceLevel, prep_minutes: d.prepMinutes, eta_minutes: eta, eligible: true }];
    });
    return { restaurant_id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, is_open: r.isOpen,
      rating: Number(r.rating), matching_dishes };
  });
  function select(fallback: boolean) {
    return eligible.map(r => ({ ...r, matching_dishes: r.matching_dishes.filter(d => {
      if (!term || d.dish_id.toLowerCase() === term || r.name.toLowerCase() === term) return true;
      if (term.includes(" ") && !/\d/.test(term) && r.name.toLowerCase().includes(term)) return true;
      if (fallback) return matchesKeywords(words, d.name, r.cuisine);
      return d.name.toLowerCase().includes(term) || r.cuisine.toLowerCase().includes(term);
    }) }));
  }
  let results = select(false);
  const retry = !!term && !results.some(r => r.matching_dishes.length)
    && (words.length > 0 || Object.keys(parsed.rules).length > 0 || /^(food|meal|lunch|dinner|something)$/i.test(term));
  if (retry) results = select(true);
  const info: { fallback_query?: string } = retry ? { fallback_query: words.join(" ") || "(filters only)" } : {};
  if (id) {
    const { matching_dishes, ...restaurant } = results[0];
    return { ...restaurant, dishes: matching_dishes.slice(0, limit ?? 25), ...info };
  }
  const rank = preferences(history);
  const condition = meal ? await weather(customer.profile.city) : undefined;
  const matches = results.filter(r => r.matching_dishes.length).map(r => {
    const ranked = r.matching_dishes.map(d => {
      const { score, reason } = rank(d.dish_id, r.restaurant_id, r.cuisine);
      const timing = meal && mealRank(d.name, meal, condition);
      const preference = [reason, timing?.reason].filter(Boolean).join(" · ");
      return { score: score + (timing?.score ?? 0) * 1000, dish: preference ? { ...d, preference } : d };
    }).sort((a, b) => b.score - a.score);
    return { score: ranked[0].score, restaurant: { ...r, matching_dishes: ranked.slice(0, 5).map(v => v.dish) } };
  }).sort((a, b) => b.score - a.score);
  return { city: customer.profile.city, ...info, has_more: matches.length > (limit ?? 5),
    restaurants: matches.slice(0, limit ?? 5).map(v => v.restaurant) };
}
