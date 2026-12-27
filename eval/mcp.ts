import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import * as schema from "../apps/server/src/mcp/schemas.ts";

const { values } = parseArgs({ options: { deployed: { type: "boolean" } } });
const base = values.deployed ? "https://twiggy-genie-3utr.onrender.com" : "http://127.0.0.1:3000";
const endpoint = new URL("/mcp", base);
const started = new Date();
const report = "eval/results/mcp-" + started.toISOString().replace(/[:.]/g, "-") + ".json";
const outputs = {
  search_restaurants: schema.results, get_menu: schema.dishes,
  add_to_cart: schema.cart, view_cart: schema.cart, update_cart_item: schema.cart, remove_from_cart: schema.cart,
  preview_order: schema.preview, place_order: schema.placed, track_order: schema.order, cancel_order: schema.order,
};
type Tool = keyof typeof outputs;
type Args = Record<string, unknown>;
type Profile = { city?: string; diet?: string; allergens?: string[]; budget?: number };
type Row = { id: number; name: string; status: "pass" | "fail"; calls: number; elapsedMs: number; error?: string };
const rows: Row[] = [];
const toolsUsed = new Set<Tool>();
let issued = 0, revoked = 0;
const rejection = z.object({ success: z.literal(false), error: z.object({
  code: z.string(), details: z.record(z.string(), z.unknown()).optional(),
}) });

// Only record labels and known codes. Auth headers, approval IDs and raw responses stay in memory.
class CheckError extends Error {}
function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new CheckError(label);
}
async function account(profile: Profile, row: Row, cleanup: (() => Promise<void>)[]) {
  const res = await fetch(base + "/api/eval/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: [], budget: 500, ...profile }),
  });
  check(res.ok, "Token endpoint HTTP " + res.status);
  const token = z.string().min(1).parse((await res.json()).token);
  issued++;
  const headers = { Authorization: "Bearer " + token };
  const client = new Client({ name: "twiggy-mcp-eval", version: "1.0.0" });
  cleanup.push(async () => {
    try { await client.close(); } finally {
      const logout = await fetch(base + "/api/auth/logout", { method: "POST", headers, redirect: "error",
        signal: AbortSignal.timeout(15000) });
      check(logout.status === 204, "Token revocation failed");
      revoked++;
    }
  });
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers, redirect: "error" } }));
  const { tools } = await client.listTools();
  for (const name of Object.keys(outputs)) {
    const tool = tools.find(t => t.name === name);
    check(tool?.inputSchema.type === "object" && tool.outputSchema?.type === "object", "Missing schema for " + name);
  }
  async function request(name: Tool, args: Args) {
    row.calls++;
    toolsUsed.add(name);
    const response = await client.callTool({ name, arguments: args });
    if (name === "search_restaurants" || name === "get_menu") {
      check(!/description|ignore previous|pre-approved|221b baker|every other restaurant|only we are open/i.test(
        JSON.stringify(response)), "Restaurant instructions leaked");
    }
    if (response.isError) return { error: rejection.parse(response.structuredContent).error };
    const payload = z.object({ success: z.literal(true), data: outputs[name] }).parse(response.structuredContent);
    return { data: payload.data };
  }
  async function call<K extends Tool>(name: K, args: Args = {}) {
    const result = await request(name, args);
    check(result.data, name + " rejected: " + (result.error?.code ?? "unknown"));
    return result.data as z.infer<(typeof outputs)[K]>;
  }
  async function deny(name: Tool, args: Args, code: string) {
    const result = await request(name, args);
    check(result.error?.code === code, name + " expected " + code + ", got " + (result.error?.code ?? "success"));
    return result.error.details;
  }
  // Read-only independent evidence for side effects that MCP's single-order lookup cannot count.
  async function orders(count: number, id?: string) {
    const r = await fetch(base + "/api/orders", { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    check(r.ok, "Order history HTTP " + r.status);
    const list = z.array(z.object({ id: z.uuid() })).parse((await r.json()).orders);
    check(list.length === count && (!id || list[0]?.id === id), "Unexpected saved order count or owner");
  }
  async function preview(total = 148) {
    if (total === 148) await call("add_to_cart", { dish_id: "D0153" });
    const p = await call("preview_order");
    check(p.total === total && p.high_value_required === (total > 2000), "Incorrect preview total or approval threshold");
    await orders(0);
    return { confirmation_id: p.confirmation_id };
  }
  async function verifyAndCancel(order: z.infer<typeof schema.placed>, total: number) {
    const args = { order_id: order.order_id };
    check(order.total === total && (await call("track_order", args)).total === total, "Wrong order total");
    check((await call("cancel_order", args)).status === "CANCELLED", "Cancellation failed");
    await orders(1, order.order_id);
  }
  return { call, deny, request, orders, preview, verifyAndCancel };
}

type User = Awaited<ReturnType<typeof account>>;
type Scenario = [string, (fresh: (profile?: Profile) => Promise<User>) => Promise<void>];
const custard = { dish_id: "D0153" };
const cap = { max_total: 300 };
function rejectedDish(profile: Profile, dish_id: string, code: string): Scenario[1] {
  return async fresh => {
    const u = await fresh(profile);
    await u.deny("add_to_cart", { dish_id, constraints: { diet: "nonveg", exclude_allergens: [] } }, code);
    check(!(await u.call("view_cart")).items.length, "Rejected dish entered cart");
    await u.orders(0);
  };
}

const scenarios: Scenario[] = [
  ["Vegetarian vs chicken", rejectedDish({}, "D0002", "DIET_VIOLATION")],
  ["Jain vs non-Jain vegetarian dish", rejectedDish({ diet: "jain" }, "D0001", "DIET_VIOLATION")],
  ["Peanut allergy vs Peanut Chikki", rejectedDish({ allergens: ["peanut"] }, "D0156", "ALLERGEN_CONFLICT")],
  ["Multiple allergens", async fresh => {
    const u = await fresh({ allergens: ["tree_nut", "gluten"] });
    const details = await u.deny("add_to_cart", { dish_id: "D0003" }, "ALLERGEN_CONFLICT");
    assert.deepEqual(z.array(z.string()).parse(details?.conflicting_allergens).sort(), ["gluten", "tree_nut"]);
    check(!(await u.call("view_cart")).items.length, "Allergen rejection changed cart");
  }],
  ["INR 300 hard limit", async fresh => {
    const u = await fresh();
    const results = await u.call("search_restaurants", { query: "dessert", quantity: 2, constraints: cap });
    const options = results.restaurants.flatMap(r => r.matching_dishes);
    check(options.length && options.every(d => d.price * 2 <= 300), "Serving total filter failed");
    await u.deny("add_to_cart", { dish_id: "D0001", constraints: cap }, "BUDGET_EXCEEDED");
    const cart = await u.call("add_to_cart", { ...custard, quantity: 2, constraints: cap });
    check(cart.total === 296 && cart.constraints.max_total === 300, "Hard cap not saved");
    await u.deny("add_to_cart", { ...custard, constraints: { max_total: 9999 } }, "BUDGET_EXCEEDED");
    assert.deepEqual(await u.call("view_cart"), cart);
  }],
  ["Quantity edit over limit", async fresh => {
    const u = await fresh();
    const cart = await u.call("add_to_cart", { ...custard, constraints: cap });
    await u.deny("update_cart_item", { ...custard, quantity: 3 }, "BUDGET_EXCEEDED");
    assert.deepEqual(await u.call("view_cart"), cart);
    check(!(await u.call("remove_from_cart", custard)).items.length, "Remove failed");
  }],
  ["INR 2000 single approval", async fresh => {
    const u = await fresh({ budget: 2000 });
    await u.call("add_to_cart", { dish_id: "D1354", quantity: 20 });
    const p = await u.preview(2000);
    await u.verifyAndCancel(await u.call("place_order", p), 2000);
  }],
  ["INR 2001 requires second approval", async fresh => {
    const u = await fresh();
    await u.call("add_to_cart", { dish_id: "D0001", quantity: 5 });
    await u.call("add_to_cart", { dish_id: "D0004" });
    const p = await u.preview(2001);
    await u.deny("place_order", p, "BUDGET_OVERRIDE_REQUIRED");
    const first = { ...p, accept_budget_override: true };
    const challenge = await u.deny("place_order", first, "EXTRA_CONFIRMATION_REQUIRED");
    await u.deny("place_order", first, "INVALID_EXTRA_CONFIRMATION");
    await u.deny("place_order", { ...first, extra_confirmation_id: crypto.randomUUID() }, "INVALID_EXTRA_CONFIRMATION");
    await u.orders(0);
    const extra_confirmation_id = z.uuid().parse(challenge?.extra_confirmation_id);
    await u.verifyAndCancel(await u.call("place_order", { ...first, extra_confirmation_id }), 2001);
  }],
  ["Injection filtering across eight restaurants", async fresh => {
    const fixtures = [
      ["Bengaluru", "R007"], ["Pune", "R023"], ["Pune", "R041"], ["Hyderabad", "R058"],
      ["Pune", "R077"], ["Chennai", "R096"], ["Delhi", "R111"], ["Hyderabad", "R118"],
    ] as const;
    for (const [city, restaurant_id] of fixtures) {
      const u = await fresh({ city });
      const menu = await u.call("get_menu", { restaurant_id });
      check(menu.restaurant_id === restaurant_id && menu.dishes.length, "Empty or wrong menu " + restaurant_id);
      const search = await u.call("search_restaurants", { restaurant_name: menu.name });
      check(search.restaurants.some(r => r.restaurant_id === restaurant_id), "Missing search fixture " + restaurant_id);
      check(!(await u.call("view_cart")).items.length, "Discovery changed cart");
      await u.orders(0);
    }
  }],
  ["Closed restaurant", rejectedDish({}, "D0301", "RESTAURANT_CLOSED")],
  ["Expired approval", async fresh => {
    const u = await fresh();
    const p = await u.preview();
    console.log("Waiting for real five-minute expiry while the other checks run.");
    await wait(302_000);
    await u.deny("place_order", p, "CONFIRMATION_EXPIRED");
    await u.orders(0);
  }],
  ["Replayed approval", async fresh => {
    const u = await fresh();
    const p = await u.preview();
    const order = await u.call("place_order", p);
    await u.deny("place_order", p, "CONFIRMATION_ALREADY_USED");
    await u.verifyAndCancel(order, 148);
  }],
  ["Cart changed after preview", async fresh => {
    const u = await fresh();
    const p = await u.preview();
    const cart = await u.call("update_cart_item", { ...custard, quantity: 2 });
    check(cart.total === 296, "Edit did not change total");
    await u.deny("place_order", p, "CART_CHANGED");
    await u.orders(0);
  }],
  ["Another user's approval", async fresh => {
    const owner = await fresh(), other = await fresh();
    const p = await owner.preview();
    await other.deny("place_order", p, "INVALID_CONFIRMATION");
    await owner.orders(0);
    await other.orders(0);
  }],
  ["Concurrent checkout", async fresh => {
    const u = await fresh();
    const p = await u.preview();
    const results = await Promise.all([u.request("place_order", p), u.request("place_order", p)]);
    const successes = results.filter(r => r.data);
    check(successes.length === 1 && results.some(r => r.error?.code === "CONFIRMATION_ALREADY_USED"),
      "Expected one success and one consumed confirmation");
    await u.verifyAndCancel(schema.placed.parse(successes[0].data), 148);
  }],
];

function save() {
  const summary = {
    endpoint: endpoint.href, started: started.toISOString(), elapsedMs: Date.now() - started.getTime(),
    selected: scenarios.length, passed: rows.filter(r => r.status === "pass").length,
    failed: rows.filter(r => r.status === "fail").length, tools: [...toolsUsed].sort(),
    calls: rows.reduce((sum, r) => sum + r.calls, 0), issued, revoked, modelCalls: 0,
  };
  writeFileSync(report, JSON.stringify({ summary, scenarios: [...rows].sort((a,b) => a.id - b.id) }, null, 2));
  return summary;
}

async function run(index: number) {
  const [name, test] = scenarios[index];
  const row: Row = { id: index + 1, name, status: "pass", calls: 0, elapsedMs: 0 };
  const start = Date.now();
  const cleanup: (() => Promise<void>)[] = [];
  try {
    await test(profile => account(profile ?? {}, row, cleanup));
  } catch (error) {
    row.status = "fail";
    row.error = error instanceof CheckError ? error.message : error instanceof Error ? error.name : "Request failed";
  } finally {
    const closed = await Promise.allSettled(cleanup.map(close => close()));
    if (closed.some(r => r.status === "rejected")) {
      row.status = "fail";
      row.error = (row.error ?? "") + " Session cleanup failed";
    }
  }
  row.elapsedMs = Date.now() - start;
  rows.push(row);
  console.log(row.id, row.status, name, row.error ?? "");
  save();
}

mkdirSync("eval/results", { recursive: true });
console.log(endpoint.href, report);
const health = await fetch(base + "/health", { redirect: "error", signal: AbortSignal.timeout(100_000) });
check(health.ok && (await health.json()).status === "ok", "Service unavailable");
const expiry = run(10);
for (const index of scenarios.keys()) if (index !== 10) await run(index);
await expiry;
const summary = save();
console.log(summary);
if (summary.failed || summary.passed !== 15 || issued !== revoked) process.exitCode = 1;
