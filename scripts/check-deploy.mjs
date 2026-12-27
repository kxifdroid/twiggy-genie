import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
if (base.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(base.hostname)) {
  throw Error("Use the HTTPS service URL.");
}
async function request(path, body, headers = {}) {
  const response = await fetch(new URL(path, base), {
    redirect: "error", signal: AbortSignal.timeout(90000),
    method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json", ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error(path + " returned HTTP " + response.status);
  return response;
}

// Wake the free instance using a read-only request. Never retry account creation or chat.
for (let attempt = 0; ; attempt++) {
  try {
    const health = await (await request("/health")).json();
    assert.equal(health.status, "ok");
    break;
  } catch (e) {
    if (attempt >= 18) throw e;
    await wait(4000);
  }
}
const html = await (await request("/")).text();
assert.ok(html.includes('id="root"'), "Genie HTML missing");
const js = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
assert.ok(js, "Genie bundle missing");
assert.match((await request(js)).headers.get("content-type") ?? "", /javascript/);
console.log("OK · Health and Genie web bundle");
const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
const { token } = await (await request("/api/eval/token", profile)).json();
assert.ok(token);
const headers = { Authorization: "Bearer " + token };
const client = new Client({ name: "twiggy-deployment-check", version: "1.0.0" });
try {
  const cart = await (await request("/api/cart", undefined, headers)).json();
  assert.equal(cart.items.length, 0);
  console.log("OK · Fresh evaluation user and Commerce API");
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), {
    requestInit: { headers, redirect: "error" },
  }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);
  const result = await client.callTool({ name: "search_restaurants", arguments: {
    query: "dessert", constraints: { max_total: 300 },
  } });
  assert.ok(result.structuredContent?.data?.restaurants?.length, "No seeded restaurants found");
  console.log("OK · MCP lists 10 tools and searches the catalogue");
  const response = await request("/api/chat", { message: "view cart", stream: true }, headers);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const events = await response.text();
  const done = events.split("\n\n").find(frame => frame.startsWith("event: done\n"));
  assert.ok(done && events.includes("event: tool_result"), "Incomplete Genie stream");
  const answer = JSON.parse(done.split("data: ")[1]);
  assert.equal(answer.usage.model_calls, 0);
  assert.ok(answer.trace.some(t => t.tool === "view_cart" && t.status === "ok"));
  console.log("OK · Streamed Genie reply through MCP with zero OpenAI calls");
} finally {
  await client.close();
  await request("/api/auth/logout", {}, headers);
}
