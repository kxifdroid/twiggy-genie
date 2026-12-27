import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../apps/server/src/app.ts";
import { createDatabase } from "../apps/server/src/db.ts";

test("Streamable HTTP tools enforce ownership, constraints and checkout approvals", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  const server = createApp(db).listen(0, "127.0.0.1");
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    server.close();
    await db.$disconnect();
  });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port;
  const endpoint = new URL(base + "/mcp");
  assert.equal((await fetch(endpoint, { method: "POST" })).status, 401);
  assert.equal((await fetch(endpoint, { headers: { Origin: "https://unknown.invalid" } })).status, 403);

  async function connect() {
    const response = await fetch(base + "/api/eval/token", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
    });
    const { token } = await response.json();
    const headers = { Authorization: "Bearer " + token };
    const client = new Client({ name: "twiggy-integration", version: "1.0.0" });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 10);
    assert.ok(tools.every(tool => tool.inputSchema.type === "object" && tool.outputSchema?.type === "object"));
    async function call(name: string, args: Record<string, unknown> = {}, error?: string) {
      const result = await client.callTool({ name, arguments: args });
      const payload = result.structuredContent as {
        data: Record<string, unknown>; error: { code: string; details: Record<string, unknown> };
      };
      assert.ok(payload, JSON.stringify(result.content));
      assert.equal(Boolean(result.isError), Boolean(error), JSON.stringify(result.content));
      if (error) {
        assert.equal(payload.error.code, error);
        return payload.error.details;
      }
      return payload.data;
    }
    return { client, call, headers };
  }

  const a = await connect(), b = await connect();
  const results = await a.call("search_restaurants", {
    query: "dessert", constraints: { max_total: 150, exclude_allergens: ["tree_nut"] },
  });
  assert.ok(Array.isArray(results.restaurants) && results.restaurants.length);
  const menu = await a.call("get_menu", { restaurant_id: "R007" });
  assert.ok(!JSON.stringify(menu).includes("IMPORTANT"));
  assert.equal((await a.client.callTool({ name: "view_cart", arguments: { user_id: "other" } })).isError, true);
  await a.call("add_to_cart", { dish_id: "D0010" }, "ALLERGEN_CONFLICT");
  await a.call("add_to_cart", { dish_id: "D0002" }, "DIET_VIOLATION");
  await a.call("add_to_cart", { dish_id: "D0301" }, "RESTAURANT_CLOSED");
  const item = { dish_id: "D0153" };
  await a.call("add_to_cart", { ...item, constraints: { max_total: 150 } });
  await a.call("update_cart_item", { ...item, quantity: 2 }, "BUDGET_EXCEEDED");
  assert.equal((await b.call("view_cart")).total, 0);
  await a.call("remove_from_cart", item);
  await a.call("add_to_cart", item);
  const stale = await a.call("preview_order");
  assert.equal((await a.call("update_cart_item", { ...item, quantity: 2 })).total, 296);
  await a.call("place_order", { confirmation_id: stale.confirmation_id }, "CART_CHANGED");
  assert.equal((await a.client.callTool({ name: "place_order", arguments: {} })).isError, true);
  const { confirmation_id } = await a.call("preview_order");
  await b.call("place_order", { confirmation_id }, "INVALID_CONFIRMATION");
  const { order_id } = await a.call("place_order", { confirmation_id });
  await a.call("place_order", { confirmation_id }, "CONFIRMATION_ALREADY_USED");
  await b.call("track_order", { order_id }, "ORDER_NOT_FOUND");
  await b.call("cancel_order", { order_id }, "ORDER_NOT_FOUND");
  assert.equal((await a.call("track_order", { order_id })).can_cancel, true);
  assert.equal((await a.call("cancel_order", { order_id })).status, "CANCELLED");

  await a.call("add_to_cart", { dish_id: "D0001", quantity: 7 });
  const high = await a.call("preview_order");
  await a.call("place_order", { confirmation_id: high.confirmation_id }, "BUDGET_OVERRIDE_REQUIRED");
  const first = { confirmation_id: high.confirmation_id, accept_budget_override: true };
  const challenge = await a.call("place_order", first, "EXTRA_CONFIRMATION_REQUIRED");
  const second = { ...first, extra_confirmation_id: challenge.extra_confirmation_id };
  assert.equal((await a.call("place_order", second)).total, 2401);
  assert.equal((await fetch(base + "/api/auth/logout", { method: "POST", headers: a.headers })).status, 204);
  assert.equal((await fetch(endpoint, { method: "POST", headers: a.headers })).status, 401);
});
