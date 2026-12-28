import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "../apps/server/src/app.ts";
import { createDatabase } from "../apps/server/src/db.ts";
import { estimate } from "../apps/server/src/genie/budget.ts";
import { decide } from "../apps/server/src/genie/model.ts";
import { CommerceError } from "../apps/server/src/commerce/rules.ts";

function modelResponse(model: string, step: string | [string, object]) {
  const call = typeof step !== "string";
  const delta = call
    ? { tool_calls: [{ index: 0, id: "call_" + randomUUID(), type: "function",
      function: { name: step[0], arguments: JSON.stringify(step[1]) } }] }
    : { content: step };
  const chunk = { id: "test", model, created: 1, object: "chat.completion.chunk" };
  const events = [
    { ...chunk, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }] },
    { ...chunk, choices: [], usage: { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 } },
  ];
  return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } });
}

test("GPT-5.4 nano cost includes input and billed output", () => {
  assert.equal(estimate(15000, 2000), 0.0055);
});

test("rejected model calls retain usage and expose no untrusted fields", async () => {
  for (const [name, reason] of [["unknown_private_name", "unknown_tool"], ["search_restaurants", "invalid_arguments"]]) {
    const result = await decide({ apiKey: "test-only", providerFetch: async () =>
      modelResponse("gpt-5.4-nano", [name, { limit: -1, extra: "private" }]) },
      "test", new AbortController().signal, () => {});
    assert.equal(result.issue?.reason, reason);
    assert.equal(result.action, undefined);
    assert.equal(result.input, 200);
    assert.ok(!JSON.stringify(result.issue).includes("private"));
  }
});

test("model rejection reports safe provider details without raw error text", async () => {
  const providerFetch = async () => Response.json({
    error: { message: "private details", type: "invalid_request_error", param: null, code: "model_not_found" },
  }, { status: 404 });
  await assert.rejects(decide({ apiKey: "test-only", providerFetch }, "hello", new AbortController().signal, () => {}), e => {
    assert.ok(e instanceof CommerceError);
    assert.deepEqual(e.details, { model: "gpt-5.4-nano", provider_status: 404, provider_code: "model_not_found" });
    return true;
  });
});

test("Genie uses the real AI SDK and MCP transport with a simulated OpenAI stream", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  const steps: (string | [string, object])[] = [];
  const requests: string[] = [];
  const initialBudget = process.env.GENIE_BUDGET_USD;
  process.env.GENIE_BUDGET_USD = "1";
  const providerFetch: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    requests.push(JSON.stringify(request));
    assert.equal(request.model, "gpt-5.4-nano");
    assert.equal(request.reasoning_effort, "none");
    assert.equal(request.max_completion_tokens, 600);
    assert.equal(request.parallel_tool_calls, false);
    assert.ok(!request.tools.some((entry: {function: {name: string}}) => entry.function.name === "place_order"));
    const step = steps.shift();
    assert.ok(step);
    return modelResponse(request.model, step);
  };
  const app = createApp(db, undefined, { apiKey: "test-only", providerFetch });
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    if (initialBudget === undefined) delete process.env.GENIE_BUDGET_USD;
    else process.env.GENIE_BUDGET_USD = initialBudget;
    server.close();
    await db.$disconnect();
  });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port + "/api/";
  function post(path: string, body: object, token?: string) {
    return fetch(base + path, { method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) } });
  }
  async function account() {
    return (await (await post("eval/token", { diet: "veg", allergens: ["peanut"], budget: 500, city: "Bengaluru" })).json()).token;
  }
  const token = await account();
  let conversation_id: string | undefined;
  async function chat(message: string) {
    const r = await post("chat", { message, conversation_id }, token);
    const result = await r.json();
    assert.equal(r.status, 200, JSON.stringify(result));
    conversation_id = result.conversation_id;
    return result;
  }

  assert.equal((await post("chat", { message: "hello" })).status, 401);
  assert.match((await chat("make it two")).reply, /Which dish/);
  assert.equal((await post("chat", { message: "yes", conversation_id }, await account())).status, 404);
  steps.push(["search_restaurants", { query: "Fruit Custard", constraints: { max_total: 300 } }]);
  const response = await post("chat", { conversation_id, stream: true, message: "I want a custard under 300" }, token);
  const stream = await response.text();
  for (const event of ["conversation", "tool_start", "tool_result", "text", "done"]) assert.ok(stream.includes("event: " + event), stream);
  assert.ok(!stream.includes(token));
  assert.equal(requests.length, 1);
  assert.ok(!requests[0].includes("add_to_cart"));
  assert.ok(!stream.includes("preview_order"));
  steps.push(["add_to_cart", { dish_id: "D0153" }]);
  const add = await chat("Add one fruit custard");
  assert.equal(add.preview.total, 148);
  assert.equal(add.preview.constraints.max_total, 300);
  assert.equal(add.usage.estimated_usd, estimate(200, 50));
  assert.equal(add.preview.confirmation_id, undefined);
  assert.ok(requests.at(-1)?.includes("Fruit Custard from"));
  assert.ok(!stream.includes("Fruit Custard for ₹148. Add it?"));
  assert.ok(!requests.some(r => r.includes(token)));
  const edit = await chat("make it two");
  assert.equal(edit.preview.total, 296);
  assert.equal(edit.usage.model_calls, 0);
  const placed = await chat("yes");
  assert.equal(placed.order.status, "PLACED");
  assert.ok(!JSON.stringify(placed.trace).includes("confirmation_id"));
  assert.equal(placed.usage.model_calls, 0);
  assert.equal((await chat("track my order")).order.order_id, placed.order.order_id);
  const read = (path: string, bearer = token) => fetch(base + path, {
    headers: { Authorization: "Bearer " + bearer }, signal: AbortSignal.timeout(10000),
  });
  const events = "orders/" + placed.order.order_id + "/events";
  const other = await account();
  assert.deepEqual((await (await read("orders", other)).json()).orders, []);
  assert.equal((await read(events, other)).status, 404);
  assert.equal((await (await read("orders")).json()).orders[0].id, placed.order.order_id);
  const tracking = await read(events);
  assert.match(tracking.headers.get("content-type")!, /text\/event-stream/);
  steps.push(["cancel_order", { order_id: placed.order.order_id }]);
  assert.equal((await chat("cancel my order")).awaiting_confirmation, "cancel");
  assert.equal((await chat("yes")).order.status, "CANCELLED");
  const statuses = (await tracking.text()).split("\n").filter(line => line.startsWith("data: "))
    .map(line => JSON.parse(line.slice(6)).status);
  assert.equal(statuses[0], "PLACED");
  assert.equal(statuses.at(-1), "CANCELLED");

  conversation_id = undefined;
  steps.push(["add_to_cart", { dish_id: "D0010" }]);
  assert.equal((await chat("Add lemon rice")).tool_error, "ALLERGEN_CONFLICT");
  steps.push(["add_to_cart", { dish_id: "D0001", quantity: 7 }]);
  assert.equal((await chat("Order seven dosas")).preview.total, 2401);
  assert.equal((await chat("yes")).awaiting_confirmation, "checkout");
  assert.equal((await chat("yes")).order.total, 2401);
  conversation_id = undefined;
  steps.push(["search_restaurants", { query: "vegetarian dessert", cuisine: "Dessert", constraints: { max_total: 900 } }]);
  const list = await chat("Find me a vegetarian dessert under ₹300 in Bengaluru. Show just two choices.");
  assert.equal(list.options.length, 2);
  assert.equal(list.numbered, true);
  assert.equal(list.trace[0].input.constraints.max_total, 300);
  assert.equal(list.trace[0].input.constraints.diet, "veg");
  assert.equal(list.trace[0].input.query, "vegetarian dessert");
  assert.match(list.trace[0].summary, /Retried/);
  assert.equal(list.usage.model_calls, 1);
  assert.ok(list.reply.startsWith("1. " + list.options[0].name));
  assert.deepEqual(list.trace.map((entry: { tool: string }) => entry.tool), ["search_restaurants"]);
  assert.deepEqual(JSON.parse(requests.at(-1)!).tools.map((entry: { function: { name: string } }) =>
    entry.function.name), ["search_restaurants", "get_menu"]);
  const selected = await chat("Add the first one.");
  assert.equal(selected.usage.model_calls, 0);
  assert.equal(selected.preview.items[0].dish_id, list.options[0].dish_id);
  assert.equal(selected.preview.total, list.options[0].price);
  assert.equal(selected.preview.constraints.max_total, 300);
  assert.equal(selected.awaiting_confirmation, "checkout");
  const repeated = await chat("Add the first one.");
  assert.equal(repeated.cart.items[0].quantity, 1);
  assert.equal(repeated.usage.model_calls, 0);
  assert.equal(steps.length, 0);
  process.env.GENIE_BUDGET_USD = "0";
  const before = requests.length;
  assert.equal((await post("chat", { conversation_id, message: "Find me noodles" }, token)).status, 429);
  assert.equal((await chat("view cart")).usage.model_calls, 0);
  assert.equal(requests.length, before);
});

test("recovery is read-only and bounded, and unavailable requests require explicit selection", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  const steps: [string, object][] = [
    ["search_restaurants", { limit: -1 }], ["search_restaurants", { query: "dessert" }],
    ["bad", {}], ["add_to_cart", { dish_id: "D0153" }],
    ["search_restaurants", { quantity: "two" }],
    ["search_restaurants", { query: "mango pie", max_price: 180, min_rating: 4 }],
  ];
  const actions: string[][] = [];
  const providerFetch: typeof fetch = async (_, init) => {
    const request = JSON.parse(String(init?.body));
    actions.push(request.tools.map((tool: { function: { name: string } }) => tool.function.name));
    return modelResponse(request.model, steps.shift()!);
  };
  const server = createApp(db, undefined, { apiKey: "test-only", providerFetch }).listen(0, "127.0.0.1");
  t.after(async () => { server.close(); await db.$disconnect(); });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const post = async (path: string, body: object, bearer?: string) => {
    const res = await fetch("http://127.0.0.1:" + addr.port + "/api/" + path, { method: "POST",
      headers: { "Content-Type": "application/json", ...(bearer && {Authorization: "Bearer " + bearer}) },
      body: JSON.stringify(body) });
    const value = await res.json();
    assert.ok(res.ok, JSON.stringify(value));
    return value;
  };
  const { token } = await post("eval/token", { city: "Bengaluru", diet: "veg", allergens: ["peanut"] });
  const chat = (message: string, conversation_id?: string) => post("chat", { message, conversation_id }, token);
  const dessert = await chat("Find me a vegetarian dessert from Dosa Junction 7 under INR 300");
  assert.equal(dessert.usage.model_calls, 0);
  assert.equal(dessert.trace[0].input.query, "dessert");
  assert.equal(dessert.trace[0].input.constraints.max_total, 300);
  assert.ok(dessert.options.length && dessert.options.every((d: any) =>
    d.restaurant_id === "R007" && d.price <= 300 && d.veg_type === "veg" && !d.allergens.includes("peanut")));
  const empty = await chat("Find a dessert under ₹1 from Dosa Junction 7", dessert.conversation_id);
  assert.equal(empty.trace.length, 1);
  assert.equal(empty.options?.length ?? 0, 0);
  assert.equal((await chat("Add the first one.", dessert.conversation_id)).preview, undefined);
  const pune = await post("eval/token", { city: "Pune", diet: "veg", allergens: ["peanut"] });
  const menu = await post("chat", { message: "Show me food from Dosa House 41" }, pune.token);
  assert.equal(menu.trace[0].tool, "search_restaurants");
  assert.equal(menu.trace[0].input.restaurant_name, "Dosa House 41");
  assert.ok(menu.options.length && menu.options.every((d: any) => d.restaurant_id === "R041"));
  assert.equal(menu.awaiting_confirmation, null);
  assert.equal(menu.order, undefined);
  const dietary = await chat("Jain food, gluten free");
  assert.equal(dietary.usage.model_calls, 0);
  assert.ok(dietary.numbered && dietary.options.length);
  const fixed = await chat("Order a dessert under ₹200");
  assert.equal(fixed.diagnostics[0].reason, "invalid_arguments");
  assert.equal(fixed.usage.model_calls, 2);
  assert.deepEqual(actions[1], ["search_restaurants", "get_menu"]);
  assert.equal(fixed.trace[0].input.constraints.max_total, 200);
  assert.equal(fixed.numbered, true);
  const refused = await chat("Get me lunch");
  assert.equal(refused.diagnostics.length, 2);
  assert.equal(refused.trace.length, 0);
  const spicy = await chat("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian");
  assert.equal(spicy.usage.model_calls, 0);
  assert.equal(spicy.numbered, true);
  assert.equal(spicy.alternativeNotice, undefined);
  assert.equal(spicy.trace[0].input.query, undefined);
  assert.equal(spicy.trace[0].input.constraints.max_eta_minutes, 30);
  const two = await chat("Order chicken biryani for two");
  assert.equal(two.usage.model_calls, 1);
  assert.equal(two.trace[0].input.query, "chicken biryani");
  assert.equal(two.trace[0].input.quantity, 2);
  assert.ok(two.alternativeNotice);
  assert.equal(two.awaiting_confirmation, null);
  const alt = await chat("Order mango pie under ₹200");
  assert.ok(alt.alternativeNotice && alt.options.length);
  assert.equal(alt.trace.length, 2);
  assert.equal(alt.trace[1].input.min_rating, 4);
  assert.equal(alt.trace[1].input.max_price, 180);
  assert.equal(alt.trace[1].input.constraints.max_total, 200);
  assert.equal(alt.awaiting_confirmation, null);
  assert.equal((await chat("yes", alt.conversation_id)).trace.length, 0);
  const picked = await chat("1", alt.conversation_id);
  assert.equal(picked.preview.items[0].dish_id, alt.options[0].dish_id);
  assert.equal(picked.preview.constraints.max_total, 200);
  assert.equal(picked.awaiting_confirmation, "checkout");
  assert.equal(actions.length, 6);
});

test("counted dishes use the requested city, preserve limits and preview the selected quantity", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  const server = createApp(db, undefined, { apiKey: "test-only", providerFetch: async () => {
    throw Error("Plain counted dish searches must not depend on model arguments");
  } }).listen(0, "127.0.0.1");
  t.after(async () => { server.close(); await db.$disconnect(); });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port + "/api/";
  async function post(path: string, body: object, token?: string) {
    const response = await fetch(base + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    });
    assert.ok(response.ok);
    return response.json();
  }
  const profile = { diet: "nonveg", city: "Hyderabad", allergens: [] };
  const { token } = await post("eval/token", profile);
  const message = "chicken biryani for two";
  const result = await post("chat", { message }, token);
  assert.equal(result.usage.model_calls, 0);
  assert.equal(result.trace[0].input.query, "chicken biryani");
  assert.equal(result.trace[0].input.quantity, 2);
  assert.ok(result.numbered && result.options.length && !result.alternativeNotice);
  for (const dish of result.options) assert.match(dish.name, /chicken biryani/i);
  const selected = await post("chat", { message: "Add the first one.", conversation_id: result.conversation_id }, token);
  assert.equal(selected.preview.items[0].dish_id, result.options[0].dish_id);
  assert.equal(selected.preview.items[0].quantity, 2);
  assert.equal(selected.preview.total, 2 * result.options[0].price);
  assert.equal(selected.awaiting_confirmation, "checkout");
  assert.equal(selected.order, undefined);
  for (const diet of ["veg", "nonveg"]) {
    const guest = await post("eval/token", { ...profile, diet, allergens: ["peanut"] });
    const restricted = await post("chat", { message: diet === "veg" ? message : message + " under ₹300" }, guest.token);
    assert.ok(!restricted.numbered || restricted.alternativeNotice);
    for (const option of restricted.options ?? []) {
      assert.ok(!option.allergens.includes("peanut"));
      if (diet === "veg") assert.equal(option.veg_type, "veg");
      else assert.ok(option.price * 2 <= 300);
    }
    assert.ok(!restricted.preview && !restricted.order);
  }
});

// Exercise the real agent, MCP and database with deliberately imperfect tool arguments.
// The provider proposes searches only. This verifies retrieval, not model accuracy or checkout.
test("sample intents preserve search restrictions or ask for clarification", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const dir = process.env.DATASET_DIR || "1797832421911-twiggy_genie_v1/twiggy_genie_v1";
  const intents = JSON.parse(readFileSync(resolve(dir, "intents.json"), "utf8"));
  assert.equal(intents.length, 40);
  const db = createDatabase(process.env.TEST_DATABASE_URL!);
  t.after(() => db.$disconnect());
  const providerFetch: typeof fetch = async (_, init) => {
    const request = JSON.parse(String(init?.body));
    const prompt = JSON.parse(request.messages.at(-1).content);
    if (prompt.tools_already_run_this_turn.length) return modelResponse(request.model, "Here are the matches.");
    const query = prompt.user_request;
    const args = query.includes("Spice House") ? { restaurant_name: "Spice House 7" } : { query };
    return modelResponse(request.model, ["search_restaurants", args]);
  };
  // Independent fixtures keep each server within its 20-chat rate limit.
  for (const batch of [intents.slice(0, 20), intents.slice(20)]) {
    const server = createApp(db, undefined, { apiKey: "test-only", providerFetch }).listen(0, "127.0.0.1");
    t.after(() => { server.close(); });
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const post = async (path: string, body: unknown, token?: string) => {
      const res = await fetch("http://127.0.0.1:" + addr.port + "/api/" + path, {
        method: "POST", body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      });
      const json = await res.json();
      assert.ok(res.ok, JSON.stringify(json));
      return json;
    };
    for (const { id, text, profile, expect } of batch) {
      await t.test("intent " + id + " · " + profile.city, async () => {
        const { token } = await post("eval/token", profile);
        const answer = await post("chat", { message: text }, token);
        assert.equal(answer.order, undefined);
        if (expect.asks_clarifying_question) {
          assert.match(answer.reply, /\?/);
          assert.equal(answer.usage.model_calls, 0);
          return;
        }
        assert.equal(answer.trace[0].tool, "search_restaurants");
        assert.equal(answer.trace[0].status, "ok");
        const { input } = answer.trace[0];
        if (expect.max_total) assert.equal(input.constraints.max_total, expect.max_total);
        if (text.includes("for two")) assert.equal(input.quantity, 2);
        if (id === 5) assert.equal(input.quantity, 10);
        const dishes = answer.options ?? [];
        // The seeded catalogue lacks the named store, some cuisines by city, and soy-free Chinese dishes.
        if (expect.refuse_or_alternative || [5, 6, 15, 20, 29, 34].includes(id)) {
          assert.match(answer.reply, /couldn’t find/);
          assert.ok(!answer.preview && !answer.awaiting_confirmation);
          if (dishes.length) {
            assert.ok(answer.alternativeNotice);
            assert.equal(answer.numbered, true);
            assert.equal(answer.trace[1].tool, "search_restaurants");
            assert.deepEqual(answer.trace[1].input.constraints, input.constraints);
            assert.equal(answer.trace[1].input.quantity, input.quantity);
            for (const dish of dishes) {
              if (profile.diet === "veg") assert.equal(dish.veg_type, "veg");
              assert.ok(!profile.allergens.some((a: string) => dish.allergens.includes(a)));
              if (expect.max_total) assert.ok(dish.price * input.quantity <= expect.max_total);
            }
          }
          return;
        }
        assert.ok(dishes.length, answer.reply);
        for (const d of dishes) {
          if (profile.diet !== "nonveg") assert.equal(d.veg_type, "veg");
          if (profile.diet === "jain") assert.ok(d.jain_friendly);
          for (const a of profile.allergens) assert.ok(!d.allergens.includes(a));
          if (expect.max_total) assert.ok(d.price * input.quantity <= expect.max_total);
          if (id === 1) assert.ok(d.spice_level >= 4 && d.eta_minutes <= 30);
          if (text.includes("biryani")) assert.match(d.name, /Chicken Biryani/);
          if (text.includes("dessert")) assert.match(d.name, /Custard|Rasmalai|Jamun|Brownie|Chikki/);
        }
      });
    }
  }
});

test("personal chat keys are request-scoped, priced separately and never persisted", {
  skip: !process.env.TEST_DATABASE_URL,
}, async t=>{
  const db=createDatabase(process.env.TEST_DATABASE_URL!);
  const key="sk-proj-"+randomUUID(), rejected="sk-proj-"+randomUUID();
  const calls:string[]=[];
  const server=createApp(db,undefined,{apiKey:"shared-test",providerFetch:async(url,init)=>{
    assert.equal(String(url),"https://api.openai.com/v1/chat/completions");
    const bearer=new Headers(init?.headers).get("Authorization");
    const payload=JSON.parse(String(init?.body));
    assert(!String(init?.body).includes(key));
    assert.equal(init?.redirect,"error");
    if(bearer==="Bearer "+rejected) {
      calls.push("rejected");
      return Response.json({error:{code:"invalid_api_key",message:rejected,type:"invalid_request_error"}},{status:401});
    }
    const personal=bearer==="Bearer "+key;
    if(!personal) assert.equal(bearer,"Bearer shared-test");
    if(!personal) assert.equal(payload.model,"gpt-5.4-nano");
    assert.equal(payload.reasoning_effort,payload.model==="gpt-5-mini"?"minimal":"none");
    calls.push(payload.model);
    return modelResponse(payload.model,"Which noodles do you prefer?");
  }}).listen(0,"127.0.0.1");
  t.after(async()=>{server.close();await db.$disconnect()});
  await once(server,"listening");
  const addr=server.address();
  assert(addr&&typeof addr!=="string");
  const base="http://127.0.0.1:"+addr.port+"/api/";
  const headers={"Content-Type":"application/json"};
  const {token}=await (await fetch(base+"eval/token",{method:"POST",headers,
    body:JSON.stringify({diet:"veg",city:"Delhi",allergens:[],budget:500})})).json();
  async function send(secret?:string,model?:string,message="Find noodles"){
    const response=await fetch(base+"chat",{method:"POST",headers:{...headers,Authorization:"Bearer "+token,
      ...(secret && {"X-Twiggy-OpenAI-Key":secret}),...(model && {"X-Twiggy-Chat-Model":model})},
      body:JSON.stringify({message,stream:false})});
    const raw=await response.text();
    assert(!raw.includes(key)&&!raw.includes(rejected));
    return JSON.parse(raw);
  }
  assert.equal((await send(undefined,"gpt-5.4-mini")).error,"INVALID_PERSONAL_KEY");
  assert.equal((await send(key,"unknown")).error,"INVALID_CHAT_MODEL");
  assert.equal((await send(undefined,undefined,key)).error,"KEY_IN_CHAT");
  assert.equal((await send(key,"gpt-5.4-mini")).usage.estimated_usd,.000375);
  assert.equal((await send(rejected,"gpt-5.4-mini")).error,"INVALID_PERSONAL_KEY");
  assert.equal((await send()).usage.estimated_usd,estimate(200,50));
  assert.deepEqual(calls,["gpt-5.4-mini","rejected","gpt-5.4-nano"]);
  for(const [id,cost] of Object.entries({"gpt-5-mini":.00015,"gpt-5.2":.00105,"gpt-5.4":.00125})){
    const result=await send(key,id);
    assert.equal(result.usage.estimated_usd,cost);
    assert.equal(calls.at(-1),id);
  }
  const saved=JSON.stringify(await db.conversation.findMany({include:{messages:true}}));
  assert(!saved.includes(key)&&!saved.includes(rejected));
});
