import { z } from "zod";
import type { Database } from "./db.ts";

// Deterministic delivery points for city-only profiles. These are estimates.
const centers = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209], Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
} as const;
const cities = Object.keys(centers) as (keyof typeof centers)[];
const aliases = new Map([["peanuts", "peanut"], ["tree_nuts", "tree_nut"], ["eggs", "egg"]]);
export const allergen = z.string().trim().toLowerCase()
  .transform(s => s.replace(/[ -]+/g, "_"))
  .transform(s => aliases.get(s) ?? s)
  .pipe(z.enum(["peanut", "tree_nut", "egg", "dairy", "soy", "gluten", "shellfish"]));

export const profile = z.strictObject({
  city: z.string().trim().toLowerCase()
    .transform(value => cities.find(c => c.toLowerCase() === value))
    .pipe(z.enum(cities)),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(allergen).max(32).transform(values => [...new Set(values)]),
  budget: z.int().positive().max(2147483647).optional(),
});

const address = z.strictObject({
  label: z.string().trim().min(1).max(40).default("Home"),
  address_text: z.string().trim().min(1).max(500),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export const editableProfile = profile.extend({ address: address.optional() });
export const login = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(12).max(128),
});
export const signup = login.extend({
  name: z.string().trim().min(1).max(80),
  profile: editableProfile,
});

export function profileData(p: z.infer<typeof editableProfile>) {
  const [lat, lng] = centers[p.city];
  const a = p.address;
  return {
    preferences: { city: p.city, diet: p.diet, allergens: p.allergens, defaultBudget: p.budget ?? null },
    address: {
      city: p.city, isDefault: true, label: a?.label ?? "City center",
      addressText: a?.address_text ?? p.city, lat: a?.lat ?? lat, lng: a?.lng ?? lng,
    },
  };
}

export async function readProfile(db: Database, userId: string) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, email: true, name: true, profile: true,
      addresses: { where: { isDefault: true }, take: 1 } },
  });
  const p = user.profile!;
  const [a] = user.addresses;
  return {
    user_id: user.id, email: user.email, name: user.name,
    city: p.city, diet: p.diet, allergens: p.allergens, budget: p.defaultBudget,
    address: a && { id: a.id, label: a.label, address_text: a.addressText, lat: Number(a.lat), lng: Number(a.lng) },
  };
}
