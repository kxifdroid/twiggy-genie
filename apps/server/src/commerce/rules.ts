import { z } from "zod";
import type { Address, Dish, Restaurant, UserProfile } from "../../../../generated/prisma/client.ts";
import { allergen, profile } from "../profile.ts";

export class CommerceError extends Error {
  constructor(readonly code: string, readonly status = 409, readonly details: Record<string, unknown> = {}) {
    super(code);
  }
}

export const positive = z.int().positive().max(2147483647);
export const quantity = z.int().min(1).max(100);
export const dishId = z.string().regex(/^D\d{4}$/);
export const limits = z.strictObject({
  diet: profile.shape.diet.optional(),
  exclude_allergens: z.array(allergen).max(32).optional(),
  max_total: positive.optional(),
  max_eta_minutes: positive.optional(),
  min_spice_level: z.int().min(0).max(5).optional(),
  max_spice_level: z.int().min(0).max(5).optional(),
});
export type Limits = z.infer<typeof limits>;
export type Customer = { profile: UserProfile; address: Address };
export type Store = Pick<Restaurant, "id" | "city" | "isOpen" | "lat" | "lng" | "name" | "rating" | "cuisine">;

const diets = ["jain", "veg", "eggetarian", "nonveg"];
export function tighten(current: Limits, extra: Limits = {}): Limits {
  const result = { ...current };
  for (const key of ["max_total", "max_eta_minutes", "max_spice_level"] as const) {
    if (extra[key] !== undefined) result[key] = Math.min(current[key] ?? Infinity, extra[key]);
  }
  if (extra.min_spice_level !== undefined) result.min_spice_level = Math.max(current.min_spice_level ?? 0, extra.min_spice_level);
  if (extra.diet && (!current.diet || diets.indexOf(extra.diet) < diets.indexOf(current.diet))) result.diet = extra.diet;
  if (extra.exclude_allergens) result.exclude_allergens = [...new Set([...(current.exclude_allergens ?? []), ...extra.exclude_allergens])];
  if ((result.min_spice_level ?? 0) > (result.max_spice_level ?? 5)) throw new CommerceError("INVALID_SPICE_RANGE", 400);
  return result;
}

export function travelMinutes(r: Store, a: Address) {
  const rad = Math.PI / 180;
  const lat = Number(r.lat) * rad, dest = Number(a.lat) * rad;
  const h = Math.sin((lat - dest) / 2) ** 2 + Math.cos(lat) * Math.cos(dest)
    * Math.sin((Number(r.lng) - Number(a.lng)) * rad / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, h)));
  return Math.ceil(km * 60 / 20);
}

export function checkStore(store: Store, customer: Customer) {
  if (store.city !== customer.profile.city || store.city !== customer.address.city) throw new CommerceError("CITY_MISMATCH");
  if (!store.isOpen) throw new CommerceError("RESTAURANT_CLOSED");
}

export function violation(d: Dish, p: UserProfile, rules: Limits, eta: number) {
  const conflicts = d.allergens.filter(a => p.allergens.includes(a) || rules.exclude_allergens?.some(x => x === a));
  if (conflicts.length) return new CommerceError("ALLERGEN_CONFLICT", 422, { dish_id: d.id, conflicting_allergens: conflicts });
  for (const diet of [p.diet, rules.diet]) {
    if ((diet === "jain" && !d.jainFriendly) ||
        ((diet === "jain" || diet === "veg") && d.vegType !== "veg") ||
        (diet === "eggetarian" && d.vegType === "nonveg")) {
      return new CommerceError("DIET_VIOLATION", 422, { dish_id: d.id });
    }
  }
  if (d.spiceLevel < (rules.min_spice_level ?? 0) || d.spiceLevel > (rules.max_spice_level ?? 5))
    return new CommerceError("SPICE_MISMATCH");
  if (rules.max_eta_minutes && eta > rules.max_eta_minutes) return new CommerceError("ETA_EXCEEDED");
}

export function checkBudget(total: number, rules: Limits) {
  if (total > 2147483647) throw new CommerceError("TOTAL_TOO_LARGE", 422);
  if (rules.max_total && total > rules.max_total)
    throw new CommerceError("BUDGET_EXCEEDED", 409, { proposed_total: total, max_total: rules.max_total });
}
