import { z } from "zod";
import { dishId, positive, quantity } from "../commerce/rules.ts";
import { profile } from "../profile.ts";

const text = z.string().trim().min(1).max(120);
const restaurantId = z.string().regex(/^R\d{3}$/);
const amount = z.int().nonnegative();
const rating = z.number().min(0).max(5);
const spice = z.int().min(0).max(5);
const restrictions = z.strictObject({
  diet: profile.shape.diet.optional(),
  exclude_allergens: z.array(text).max(32).optional(),
  max_total: positive.optional(),
  max_eta_minutes: positive.optional(),
  min_spice_level: spice.optional(),
  max_spice_level: spice.optional(),
});
const query = {
  query: text.optional(), max_price: positive.optional(), quantity: quantity.optional(),
  constraints: restrictions.optional(),
};
export const search = z.strictObject({
  ...query, restaurant_name: text.optional(), city: text.optional(), cuisine: text.optional(),
  min_rating: rating.optional(), limit: z.int().min(1).max(20).optional(),
});
export const menu = z.strictObject({ ...query, restaurant_id: restaurantId, limit: z.int().min(1).max(25).optional() });
const line = { dish_id: dishId, expected_cart_version: amount.optional() };
export const add = z.strictObject({ ...line, quantity: quantity.optional(), constraints: restrictions.optional() });
export const edit = add.extend({ replacement_dish_id: dishId.optional() });
export const remove = z.strictObject(line);
export const track = z.strictObject({ order_id: z.uuid() });
export const cancel = track.extend({ reason: z.string().trim().max(500).optional() });

const dish = z.strictObject({
  preference: z.string().optional(),
  dish_id: dishId, name: text, price: positive, rating,
  veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(),
  allergens: z.array(text), spice_level: spice, prep_minutes: positive, eta_minutes: positive, eligible: z.boolean(),
});
const store = { restaurant_id: restaurantId, name: text, cuisine: text, city: text, is_open: z.boolean(), rating };
export const results = z.strictObject({
  city: text, fallback_query: z.string().optional(), has_more: z.boolean(), restaurants: z.array(z.strictObject({ ...store, matching_dishes: z.array(dish) })),
});
export const dishes = z.strictObject({ ...store, fallback_query: z.string().optional(), dishes: z.array(dish) });

const item = z.strictObject({ dish_id: dishId, name: text, quantity, unit_price: positive });
const price = { total: amount, currency: z.literal("INR") };
export const cart = z.strictObject({
  ...price, cart_id: z.uuid().nullable(), version: amount, restaurant_id: restaurantId.nullable(),
  restaurant_name: text.nullable(), items: z.array(item.extend({ line_total: positive })),
  constraints: restrictions, warnings: z.array(z.string()), eta_minutes: amount,
  budget_exceeded: z.boolean(), requires_extra_confirmation: z.boolean(),
});
export const preview = cart.extend({
  subtotal: positive, delivery_fee: amount, cart_version: positive, confirmation_id: z.uuid(),
  expires_at: z.iso.datetime(), budget_override_required: z.boolean(), high_value_required: z.boolean(),
  requires_confirmation: z.literal(true),
  delivery_address: z.strictObject({
    id: z.uuid(), label: text, address_text: z.string(), city: text, lat: z.number(), lng: z.number(),
  }),
});
export const placed = z.strictObject({
  ...price, order_id: z.uuid(), status: z.literal("PLACED"), eta_minutes: positive,
  estimated_delivery_at: z.iso.datetime(),
});
const status = z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]);
export const order = z.strictObject({
  ...price, order_id: z.uuid(), restaurant_name: text, status, items: z.array(item),
  history: z.array(z.strictObject({ status, occurred_at: z.iso.datetime() })),
  can_cancel: z.boolean(), remaining_eta_minutes: amount,
});
