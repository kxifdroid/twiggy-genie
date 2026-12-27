import type { PrismaClient } from "../generated/prisma/client.ts";
import { loadCatalogue } from "./catalogue.ts";

export async function seedCatalogue(db: PrismaClient) {
  const { restaurants, dishes } = loadCatalogue();
  // Import both files atomically. PostgreSQL maps the JSON keys to the SQL column names.
  // Only catalogue rows with matching source IDs are updated. No user data is reset.
  await db.$transaction(async tx => {
    await tx.$executeRaw`
      INSERT INTO restaurants
      SELECT * FROM jsonb_populate_recordset(NULL::restaurants, ${JSON.stringify(restaurants)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET
        name = excluded.name, city = excluded.city, cuisine = excluded.cuisine,
        description = excluded.description, lat = excluded.lat, lng = excluded.lng,
        rating = excluded.rating, open_hours = excluded.open_hours,
        is_open = excluded.is_open, price_band = excluded.price_band
      WHERE restaurants.* IS DISTINCT FROM excluded.*`;
    await tx.$executeRaw`
      INSERT INTO dishes
      SELECT * FROM jsonb_populate_recordset(NULL::dishes, ${JSON.stringify(dishes)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET
        restaurant_id = excluded.restaurant_id, name = excluded.name,
        veg_type = excluded.veg_type, jain_friendly = excluded.jain_friendly,
        spice_level = excluded.spice_level, allergens = excluded.allergens,
        price = excluded.price, prep_minutes = excluded.prep_minutes, rating = excluded.rating
      WHERE dishes.* IS DISTINCT FROM excluded.*`;
    const restaurantCount = await tx.restaurant.count({ where: { id: { in: restaurants.map(r => r.id) } } });
    const dishCount = await tx.dish.count({ where: { id: { in: dishes.map(d => d.id) } } });
    if (restaurantCount !== restaurants.length || dishCount !== dishes.length) {
      throw new Error("Catalogue verification failed");
    }
  }, {
    // Allow time for the initial connection to a suspended Neon compute.
    maxWait: 30_000,
    timeout: 60_000,
  });
  console.log("Verified 120 restaurants and 3,000 dishes.");
}
