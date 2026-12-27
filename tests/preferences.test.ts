import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createDatabase } from "../apps/server/src/db.ts";
import { createApp } from "../apps/server/src/app.ts";
import { changeCart, viewCart, repeatDelivered } from "../apps/server/src/commerce/cart.ts";
import { placeOrder, previewOrder } from "../apps/server/src/commerce/checkout.ts";
import { preferences, usual } from "../apps/server/src/commerce/preferences.ts";

test("usual compares whole baskets and treats tied frequencies as ambiguous", () => {
  const first = { id: "1", restaurantId: "R001", restaurant: { name: "A", cuisine: "Chinese" },
    items: [{ dishId: "D0001", quantity: 1 }] };
  const second = { ...first, id: "2", items: [{ dishId: "D0001", quantity: 5 }] };
  const third = { ...first, id: "3", restaurantId: "R002", restaurant: { name: "B", cuisine: "Healthy" },
    items: [{ dishId: "D0026", quantity: 100 }] };
  assert.equal(usual([first, second]).kind, "tie");
  assert.equal(usual([first, third], "B").kind, "match");
  assert.equal(usual([first], "missing").kind, "missing");
  const favorite = usual([third, second, first, { ...first, id: "0" }]);
  assert.ok(favorite.kind === "match" && favorite.order.id === "1" && favorite.count === 2);
  const rank = preferences([third, second, first]);
  assert.ok(rank("D0001", "R001", "Chinese").score > rank("D0026", "R002", "Healthy").score);
});

test("Genie learns only from own deliveries and repeats atomically with live checks", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  const server = createApp(db, undefined, { apiKey: "test-only", providerFetch: async () => {
    throw Error("Unexpected model request");
  } }).listen(0, "127.0.0.1");
  t.after(async () => { server.close(); await db.$disconnect(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port + "/api/";
  async function request(path: string, token?: string, body?: unknown) {
    const r = await fetch(base + path, { method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: JSON.stringify(body) });
    const result = await r.json();
    assert.ok(r.ok, JSON.stringify(result));
    return result;
  }
  async function account() {
    const { token } = await request("eval/token", undefined, { diet: "veg", city: "Bengaluru", allergens: [], budget: 500 });
    const { user_id } = await request("profile", token);
    return { token, user_id };
  }
  const { token, user_id: uid } = await account();
  const other = await account();
  async function chat(message: string, conversation_id?: string, bearer = token) {
    const answer = await request("chat", bearer, { message, conversation_id });
    assert.equal(answer.usage.model_calls, 0);
    return answer;
  }
  const add = (dish_id: string, quantity: number) => changeCart(db, uid, { action: "add", dish_id, quantity });
  await add("D0153", 2);
  await add("D0157", 1);
  const original = await placeOrder(db, uid, { confirmation_id: (await previewOrder(db, uid, {})).confirmation_id });
  const where = { id: original.order_id };
  assert.match((await chat("order my usual")).reply, /don’t have/);
  await db.order.update({ where, data: { status: "CANCELLED" } });
  assert.match((await chat("order my usual")).reply, /don’t have/);
  await db.order.update({ where, data: { status: "DELIVERED" } });
  assert.match((await chat("order my usual", undefined, other.token)).reply, /don’t have/);
  await assert.rejects(repeatDelivered(db, other.user_id, original.order_id, {
    dish_id: "D0153", expected_cart_version: 0,
  }), /ORDER_NOT_AVAILABLE/);
  const recommendations = await chat("recommend something based on my past orders");
  assert.equal(recommendations.options[0].preference, "Ordered before");
  assert.ok(["D0153", "D0157"].includes(recommendations.options[0].dish_id));
  assert.match((await chat("what is my usual?")).reply, /2 × Fruit Custard/);
  assert.match((await chat("order my usual from another store")).reply, /couldn’t find/);
  assert.equal((await chat("order my usual under ₹300")).tool_error, "BUDGET_EXCEEDED");
  assert.equal((await chat("order my usual without gluten")).tool_error, "ALLERGEN_CONFLICT");
  await db.userProfile.update({ where: { userId: uid }, data: { allergens: ["gluten"] } });
  assert.equal((await chat("order my usual")).tool_error, "ALLERGEN_CONFLICT");
  assert.ok((await chat("recommend something")).options.every((d: { allergens: string[] }) => !d.allergens.includes("gluten")));
  assert.equal((await viewCart(db, uid)).items.length, 0);
  await db.userProfile.update({ where: { userId: uid }, data: { allergens: [], defaultBudget: 200 } });
  const review = await chat("order my usual from Dosa Junction 7");
  assert.equal(review.awaiting_confirmation, "checkout");
  assert.equal(review.preview.total, 482);
  assert.equal(review.preview.items.length, 2);
  assert.equal(review.preview.budget_override_required, true);
  assert.equal(review.order, undefined);
  assert.match((await chat("order my usual")).reply, /already have items/);
  assert.equal((await viewCart(db, uid)).total, 482);
  const placed = await chat("yes", review.conversation_id);
  assert.equal(placed.order.total, 482);
  assert.notEqual(placed.order.order_id, original.order_id);
  assert.equal((await chat("yes", review.conversation_id)).order, undefined);

  // Build a second, high-value delivery using the actual two-stage approval flow.
  await add("D0001", 7);
  const high = await previewOrder(db, uid, {});
  const approve = { confirmation_id: high.confirmation_id, accept_budget_override: true };
  await assert.rejects(placeOrder(db, uid, approve), /EXTRA_CONFIRMATION_REQUIRED/);
  const challenge = await db.orderConfirmation.findUniqueOrThrow({ where: { id: high.confirmation_id } });
  const large = await placeOrder(db, uid, { ...approve, extra_confirmation_id: challenge.extraConfirmationId });
  await db.order.update({ where: { id: large.order_id }, data: { status: "DELIVERED" } });
  assert.match((await chat("order my usual")).reply, /equally frequent/);
  assert.equal((await viewCart(db, uid)).items.length, 0);
  const retry = await chat("repeat my last order");
  assert.equal(retry.preview.high_value_required, true);
  const firstYes = await chat("yes", retry.conversation_id);
  assert.equal(firstYes.order, undefined);
  assert.equal(firstYes.awaiting_confirmation, "checkout");
  assert.equal((await chat("yes", retry.conversation_id)).order.total, 2401);
});
