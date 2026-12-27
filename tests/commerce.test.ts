import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDatabase } from "../apps/server/src/db.ts";
import { changeCart, viewCart } from "../apps/server/src/commerce/cart.ts";
import { previewOrder, placeOrder } from "../apps/server/src/commerce/checkout.ts";
import { orderDetails } from "../apps/server/src/commerce/orders.ts";
import { catalogue } from "../apps/server/src/commerce/catalogue.ts";
import { checkBudget, tighten } from "../apps/server/src/commerce/rules.ts";
import { cuisineName, keywords, parseSearch } from "../apps/server/src/commerce/search.ts";

test("search separates exclusions, quantity and dietary limits from dish keywords", () => {
  const parsed = parseSearch("Find vegetarian dosas for two without peanuts, dairy and soy under ₹300");
  assert.deepEqual(parsed.rules, { diet: "veg", exclude_allergens: ["peanut", "dairy", "soy"], max_total: 300 });
  assert.equal(parsed.servings, 2);
  assert.deepEqual(keywords(parsed.term), ["dosa"]);
  assert.deepEqual(keywords("shrimp curries"), ["prawn", "curry"]);
  assert.deepEqual(keywords("paneer biryanis"), ["paneer", "biryani"]);
  assert.equal(cuisineName("Dessert"), "desserts");
  for (const name of ["Street Food", "South Indian", "North Indian", "Chinese", "Desserts", "Biryani", "Healthy", "Seafood"]) {
    assert.equal(cuisineName(parseSearch(name).term), name.toLowerCase());
  }
  assert.equal(parseSearch("egg fried rice").term, "egg fried rice");
});

test("request constraints can only narrow existing restrictions", () => {
  const rules = tighten({ max_total: 300, diet: "jain", exclude_allergens: ["soy"] },
    { max_total: 500, diet: "veg", exclude_allergens: ["egg"] });
  assert.deepEqual(rules, { max_total: 300, diet: "jain", exclude_allergens: ["soy", "egg"] });
  assert.doesNotThrow(() => checkBudget(300, rules));
  assert.throws(() => checkBudget(301, rules), /BUDGET_EXCEEDED/);
});

test("commerce safeguards and lifecycle on the seeded catalogue", { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  t.after(() => db.$disconnect());
  const user = await db.user.create({ data: {
    name: "Commerce test", isTestUser: true,
    profile: { create: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudget: 500 } },
    addresses: { create: { city: "Bengaluru", lat: 12.9716, lng: 77.5946, label: "Home", addressText: "Test", isDefault: true } },
  } });
  const uid = user.id;
  const change = (body: object) => changeCart(db, uid, body);
  const preview = () => previewOrder(db, uid, {});
  const place = (confirmation_id: string) => placeOrder(db, uid, { confirmation_id });
  const item = { action: "add", dish_id: "D0001" };

  await t.test("search intersects profile, spice, price, ETA and open status", async () => {
    const result = await catalogue(db, uid, { min_spice_level: "4", max_price: "300", max_eta_minutes: "60", diet: "nonveg" });
    assert.ok("restaurants" in result && result.restaurants.length);
    for (const r of result.restaurants) {
      assert.equal(r.is_open, true);
      assert.equal("description" in r, false);
      for (const d of r.matching_dishes) {
        assert.ok(d.price <= 300 && d.spice_level >= 4 && d.eta_minutes <= 60 && d.eta_minutes >= d.prep_minutes);
        assert.ok(d.veg_type === "veg" && !d.allergens.includes("peanut"));
      }
    }
    await assert.rejects(change({ ...item, constraints: { max_eta_minutes: 1 } }), /ETA_EXCEEDED/);
    await assert.rejects(change({ action: "add", dish_id: "D0026" }), /CITY_MISMATCH/);
    await assert.rejects(change({ ...item, dish_id: "D0002" }), /DIET_VIOLATION/);
    await assert.rejects(change({ ...item, dish_id: "D0301" }), /RESTAURANT_CLOSED/);
    assert.equal((await viewCart(db, uid)).total, 0);
  });

  await t.test("fallback retains all filters and never substitutes an unavailable dish", async () => {
    const search = async (filters: object) => {
      const result = await catalogue(db, uid, filters);
      assert.ok("restaurants" in result);
      return result.restaurants.flatMap(r => r.matching_dishes);
    };
    const query = "vegetarian sweets under ₹150";
    const matches = await search({ query, cuisine: "Dessert", max_total: 300 });
    assert.ok(matches.length);
    assert.ok(matches.every(d => d.price <= 150 && !d.allergens.includes("peanut") && d.veg_type === "veg"));
    for (const filters of [{ max_price: 1 }, { max_total: 1 }, { quantity: 100 }, { max_eta_minutes: 1 },
      { restaurant_name: "Spice House 7" }, { cuisine: "Chinese" }, { query: "vegan mango desserts" },
      { query: "peanut chikkis" }, { query: "vegetarian chicken biryanis" }]) {
      assert.deepEqual(await search({ query, ...filters }), []);
    }
    const menu = await catalogue(db, uid, { query: "vegetarian fruit custards" }, "R007");
    assert.ok("dishes" in menu && menu.dishes.length && menu.dishes.every(d => d.name.includes("Fruit Custard")));
    assert.equal((await viewCart(db, uid)).total, 0);
  });

  await t.test("failed swaps roll back and stale, foreign or expired previews fail", async () => {
    const original = await change(item);
    await assert.rejects(change({ action: "edit", dish_id: item.dish_id, replacement_dish_id: "D0010" }), /ALLERGEN_CONFLICT/);
    assert.deepEqual(await viewCart(db, uid), original);
    const first = await preview();
    await assert.rejects(placeOrder(db, randomUUID(), { confirmation_id: first.confirmation_id }), /INVALID_CONFIRMATION/);
    await change({ action: "edit", dish_id: item.dish_id, quantity: 1 });
    await assert.rejects(place(first.confirmation_id), /CART_CHANGED/);
    const second = await preview();
    await db.orderConfirmation.update({ where: { id: second.confirmation_id }, data: { expiresAt: new Date(0) } });
    await assert.rejects(place(second.confirmation_id), /CONFIRMATION_EXPIRED/);
    await db.userProfile.update({ where: { userId: uid }, data: { allergens: ["peanut", "gluten"] } });
    await change({ action: "clear" });
    await assert.rejects(change({ ...item, dish_id: "D0003" }), /ALLERGEN_CONFLICT/);
  });

  await t.test("concurrent placement creates one order and tracking catches up after downtime", async () => {
    await change(item);
    const { confirmation_id } = await preview();
    const attempts = await Promise.allSettled([place(confirmation_id), place(confirmation_id)]);
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
    assert.match(String(attempts.find(a => a.status === "rejected")?.reason), /CONFIRMATION_ALREADY_USED/);
    const order = await db.order.findUniqueOrThrow({ where: { confirmationId: confirmation_id } });
    assert.equal((await viewCart(db, uid)).total, 0);
    await assert.rejects(orderDetails(db, randomUUID(), order.id, {}), /ORDER_NOT_FOUND/);
    const past = new Date(Date.now() - 92000);
    await db.order.update({ where: { id: order.id }, data: { createdAt: past } });
    await db.orderStatusHistory.updateMany({ where: { orderId: order.id }, data: { occurredAt: past } });
    const delivered = await orderDetails(db, uid, order.id, {});
    assert.deepEqual(delivered.history.map(h => h.status), ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    assert.equal(delivered.remaining_eta_minutes, 0);
    assert.equal((await orderDetails(db, uid, order.id)).status, "DELIVERED");
  });

  await t.test("high-value orders require a new challenge and explicit budget approval", async () => {
    await change({ ...item, quantity: 7 });
    const { confirmation_id } = await preview();
    await assert.rejects(place(confirmation_id), /BUDGET_OVERRIDE_REQUIRED/);
    const input = { confirmation_id, accept_budget_override: true };
    await assert.rejects(placeOrder(db, uid, input), /EXTRA_CONFIRMATION_REQUIRED/);
    await assert.rejects(placeOrder(db, uid, { ...input, extra_confirmation_id: randomUUID() }), /INVALID_EXTRA_CONFIRMATION/);
    const saved = await db.orderConfirmation.findUniqueOrThrow({ where: { id: confirmation_id } });
    const result = await placeOrder(db, uid, { ...input, extra_confirmation_id: saved.extraConfirmationId });
    assert.equal((await orderDetails(db, uid, result.order_id, {})).status, "CANCELLED");
    assert.equal((await orderDetails(db, uid, result.order_id)).status, "CANCELLED");
  });
});
