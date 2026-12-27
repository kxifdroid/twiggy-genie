import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createApp } from "../apps/server/src/app.ts";
import { createDatabase } from "../apps/server/src/db.ts";
import { profile } from "../apps/server/src/profile.ts";

const prefs = { city: "Bengaluru", diet: "eggetarian", allergens: ["peanuts", "tree nuts"], budget: 500 };

test("normalizes profile input and rejects unsafe or unsupported fields", () => {
  assert.deepEqual(profile.parse(prefs).allergens, ["peanut", "tree_nut"]);
  for (const change of [{ city: "London" }, { allergens: ["unknown"] }, { diet: "other" },
    { budget: -1 }, { user_id: "another" }]) {
    assert.equal(profile.safeParse({ ...prefs, ...change }).success, false);
  }
});

// Supply a migrated disposable database explicitly. Never default to the app database.
test("auth, isolation, revocation, expiry and fresh evaluation users", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  const server = createApp(db).listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await db.$disconnect();
  });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = "http://127.0.0.1:" + addr.port + "/api/";
  async function request(method: string, path: string, status: number, body?: unknown, token?: string) {
    const r = await fetch(baseUrl + path, {
      method, headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, status, method + " " + path + " returned " + r.status);
    return status === 204 ? null : await r.json();
  }
  const credentials = { email: randomUUID() + "@example.com", password: randomUUID() };
  const signup = { ...credentials, profile: prefs, name: "Test" };
  const user = await request("POST", "auth/signup", 201, signup);
  await request("POST", "auth/signup", 409, signup);
  await request("POST", "auth/login", 401, { ...credentials, password: randomUUID() });
  const login = await request("POST", "auth/login", 200, credentials);
  assert.notEqual(login.token, user.token);
  await request("GET", "profile", 401);
  await request("GET", "profile", 401, undefined, "bad");
  const updated = await request("PUT", "profile", 200, { ...prefs, city: "Pune",
    address: { address_text: "Test Road", lat: 18.5, lng: 73.8 } }, login.token);
  assert.equal(updated.address.address_text, "Test Road");
  assert.equal(updated.user_id, user.user_id);
  assert.equal(updated.passwordHash, undefined);
  const mcp = await request("POST", "auth/tokens", 201, undefined, login.token);
  const list = await request("GET", "auth/tokens", 200, undefined, user.token);
  assert.equal(list.tokens[0].token_id, mcp.token_id);
  assert.equal(list.tokens[0].token, undefined);
  assert.equal((await request("GET", "profile", 200, undefined, mcp.token)).city, "Pune");
  await request("PUT", "profile", 403, prefs, mcp.token);
  const other = await request("POST", "auth/signup", 201, { ...signup, email: randomUUID() + "@example.com" });
  await request("DELETE", "auth/tokens/" + mcp.token_id, 404, undefined, other.token);
  await request("DELETE", "auth/tokens/" + mcp.token_id, 204, undefined, user.token);
  await request("GET", "profile", 401, undefined, mcp.token);
  await request("POST", "auth/logout", 204, undefined, login.token);
  await request("GET", "profile", 401, undefined, login.token);
  const first = await request("POST", "eval/token", 200, prefs);
  const second = await request("POST", "eval/token", 200, prefs);
  assert.deepEqual(Object.keys(first), ["token"]);
  const a = await request("GET", "profile", 200, undefined, first.token);
  const b = await request("GET", "profile", 200, undefined, second.token);
  assert.notEqual(a.user_id, b.user_id);
  assert.deepEqual(a.allergens, ["peanut", "tree_nut"]);
  assert.equal(a.budget, 500);
  await request("POST", "auth/tokens", 403, undefined, first.token);
  await request("POST", "eval/token", 400, { ...prefs, diet: "bad" });
  await db.authSession.updateMany({ where: { userId: a.user_id }, data: { expiresAt: new Date(0) } });
  await request("GET", "profile", 401, undefined, first.token);
});
