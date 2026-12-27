import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const rating = z.number().min(0).max(5);
const text = z.string().min(1);
const restaurantId = z.string().regex(/^R\d{3}$/);
const restaurant = z.strictObject({
  id: restaurantId, name: text, city: text, cuisine: text, description: text,
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  rating, open_hours: text, is_open: z.boolean(), price_band: z.int().min(1).max(4),
});
const dish = z.strictObject({
  id: z.string().regex(/^D\d{4}$/), restaurant_id: restaurantId, name: text,
  veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(),
  spice_level: z.int().min(0).max(5),
  allergens: z.array(z.enum(["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"])),
  price: z.int().positive(), prep_minutes: z.int().positive(), rating,
});

export function parseCatalogue(rawRestaurants: unknown, rawDishes: unknown) {
  const restaurants = z.array(restaurant).length(120).parse(rawRestaurants);
  const dishes = z.array(dish).length(3000).parse(rawDishes);
  for (const [prefix, rows, width] of [["R", restaurants, 3], ["D", dishes, 4]] as const) {
    const ids = new Set(rows.map(row => row.id));
    for (let i = 1; i <= rows.length; i++) {
      const expected = prefix + String(i).padStart(width, "0");
      if (!ids.has(expected)) throw new Error("Missing catalogue ID " + expected);
    }
  }
  const counts = new Map(restaurants.map(r => [r.id, 0]));
  for (const d of dishes) {
    const count = counts.get(d.restaurant_id);
    if (count === undefined) throw new Error("Unknown restaurant for " + d.id);
    counts.set(d.restaurant_id, count + 1);
  }
  for (const [id, count] of counts) {
    if (count !== 25) throw new Error(id + " must have 25 dishes");
  }
  return { restaurants, dishes };
}

export function loadCatalogue() {
  const dir = process.env.DATASET_DIR || "1797832421911-twiggy_genie_v1/twiggy_genie_v1";
  const read = (file: string): unknown => JSON.parse(readFileSync(resolve(dir, file), "utf8"));
  return parseCatalogue(read("restaurants.json"), read("dishes.json"));
}

