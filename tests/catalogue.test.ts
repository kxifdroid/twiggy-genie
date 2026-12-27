import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCatalogue, parseCatalogue } from "../prisma/catalogue.ts";

const { restaurants, dishes } = loadCatalogue();

test("preserves closed restaurants, original IDs and allergen arrays", () => {
  assert.equal(restaurants.filter(r => !r.is_open).length, 9);
  assert.equal(new Set(restaurants.map(r => r.city)).size, 6);
  assert.deepEqual(dishes.find(d => d.id === "D0151")?.allergens, ["dairy", "tree_nut"]);
  assert.equal(dishes.find(d => d.id === "D0001")?.restaurant_id, "R001");
});

test("rejects duplicated IDs and orphan dishes before database writes", () => {
  const [first, ...rest] = dishes;
  assert.throws(() => parseCatalogue(restaurants, [rest[0], ...rest]), /Missing catalogue ID/);
  assert.throws(() => parseCatalogue(restaurants, [{ ...first, restaurant_id: "R999" }, ...rest]), /Unknown restaurant/);
});
