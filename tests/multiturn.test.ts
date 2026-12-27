import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { isolated } from "../eval/database.ts";
import { createApp } from "../apps/server/src/app.ts";
import { normalize } from "../apps/server/src/genie/language.ts";
import { mealAt, mealRank } from "../apps/meal.ts";
import { weather } from "../apps/server/src/commerce/weather.ts";
import { parseSearch } from "../apps/server/src/commerce/search.ts";
import { speechError, transcript } from "../apps/web/src/transcript.ts";

test("dictation returns bounded editable text and useful failure messages", () => {
  assert.equal(transcript("one","  dosa "), "one dosa");
  assert.equal(transcript("","haan order place karo"),"haan order place karo");
  assert.equal(transcript("", "a".repeat(1001)).length,1000);
  assert.match(speechError("not-allowed"), /denied/);
  assert.match(speechError("no-speech"), /No speech/);
  assert.match(speechError("network"), /type/);
});

test("IST meal boundaries, preferences and optional city weather", async () => {
  for (const [h,m] of [[4,"late night"],[5,"breakfast"],[11,"lunch"],[16,"snacks"],[19,"dinner"],[23,"late night"]] as const)
    assert.equal(mealAt(new Date(Date.UTC(2026,0,1,h-6,30))),m);
  assert.ok(mealRank("Masala Dosa","breakfast").score > mealRank("Rice","breakfast").score);
  assert.ok(mealRank("Soup","dinner","rain").score > 0);
  const old = process.env.GENIE_WEATHER;
  try {
    process.env.GENIE_WEATHER = "true";
    const fetcher: typeof fetch = async url => {
      assert.match(String(url),/latitude=12.97&longitude=77.59/);
      return Response.json({current:{temperature_2m:33,precipitation:0}});
    };
    assert.equal(await weather("Bengaluru",fetcher),"hot");
    assert.equal(await weather("Pune",async () => { throw Error("offline"); }),undefined);
  } finally {
    if (old === undefined) delete process.env.GENIE_WEATHER;
    else process.env.GENIE_WEATHER = old;
  }
});
test("Hinglish dictation, timing, allergies and confirmation boundaries", () => {
  assert.equal(normalize("पहला वाला ऐड करो").message,"add the first one");
  assert.equal(normalize("हाँ ऑर्डर प्लेस करो").message,"approve order");
  assert.equal(normalize("Haan").ambiguous,true);
  assert.equal(normalize("Yes?").ambiguous,true);
  assert.equal(normalize("nahi cancel kar do").message,"no");
  assert.equal(normalize("Mera usual order kar do").message,"order my usual");
  assert.equal(parseSearch(normalize("Bina pyaaz aur lehsun ka kuch dikhao").message).rules.diet,"jain");
  assert.equal(parseSearch(normalize("Bhai 30 minute ke andar dikhao").message).rules.max_eta_minutes,30);
  assert.equal(parseSearch(normalize("Mujhe peanuts se allergy hai").message).rules.exclude_allergens?.[0],"peanut");
});

test("multi-turn conversations over loopback MCP, no paid provider", async t => isolated(async db => {
  async function session(web = false) {
    const server = createApp(db,undefined,{apiKey:"test-only",providerFetch:async()=>{throw Error("Unexpected model dispatch");}})
      .listen(0,"127.0.0.1");
    t.after(()=>{server.close();});
    await once(server,"listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = "http://127.0.0.1:"+address.port+"/api/";
    let token = "", conversation_id: string | undefined;
    async function api(path: string, body?: object) {
      const res = await fetch(base+path, {method:body?"POST":"GET",body:body && JSON.stringify(body),
        headers:{"Content-Type":"application/json",...(token && {Authorization:"Bearer "+token})}});
      const data = await res.json();
      assert(res.ok, path+" "+data.error);
      return data;
    }
    const profile={city:"Bengaluru",diet:"veg",allergens:["peanut"],budget:500};
    token=(await (web ? api("auth/signup",{profile,email:"qa@example.com",password:"temporary-test-only",name:"QA"}) :
      api("eval/token",profile))).token;
    return {api, async chat(message:string) {
      const a=await api("chat",{message,conversation_id});
      conversation_id=a.conversation_id;
      assert.equal(a.usage.model_calls,0);
      return a;
    }};
  }
  await t.test("Hinglish search, selection, edit, refusal, tracking and English switch",async()=>{
    const {chat,api}=await session();
    const a=await chat("Bhai kuch spicy veg dikhao 300 ke andar, peanuts nahi chahiye");
    assert(a.numbered && a.hinglish);
    for(const d of a.options) assert(d.price<=300 && d.spice_level>=4 && d.veg_type==="veg" && !d.allergens.includes("peanut"));
    const picked=await chat("Pehla wala add karo");
    assert.equal(picked.preview.constraints.max_total,300);
    assert.equal((await chat("Do kar do")).tool_error,"BUDGET_EXCEEDED");
    await chat("checkout");
    await chat("haan");
    await chat("Haan order place karo");
    assert.equal((await api("orders")).orders.length,0);
    await chat("preview order");
    await chat("Nahi cancel kar do");
    assert.equal((await api("orders")).orders.length,0);
    await chat("preview order");
    assert.equal((await chat("Haan order place karo")).order.status,"PLACED");
    assert((await chat("Mera order kaha tak pahucha?")).order);
    assert.equal((await chat("What should I eat now?")).hinglish,undefined);
  });
  await t.test("comparison and stale swaps preserve other lines",async()=>{
    const {api,chat}=await session();
    await api("cart/items",{dish_id:"D0001",constraints:{max_total:1000}});
    await api("cart/items",{dish_id:"D0013"});
    assert.match((await chat("Make it two")).reply,/Which/);
    const options=await chat("Swap the dosa for something less spicy");
    assert(options.swap && options.options.every((d:{spice_level:number})=>d.spice_level<4));
    await api("cart/items",{dish_id:"D0013"});
    assert.match((await chat("Add the first one")).reply,/Cart changed/);
  });
  await t.test("cheaper swap, same store, new preview, duplicate selection protection",async()=>{
    const {api,chat}=await session();
    await api("cart/items",{dish_id:"D0001",constraints:{max_total:350}});
    const a=await chat("Thoda sasta dikhao");
    assert(a.swap && a.options.length && a.options[0].price<343);
    const b=await chat("Pehla wala add karo");
    assert.equal(b.preview.items[0].dish_id,a.options[0].dish_id);
    assert.equal(b.preview.constraints.max_total,350);
    assert.equal((await chat("Add the first one")).cart.items.length,1);
    assert.equal((await chat("Add another one")).tool_error,"BUDGET_EXCEEDED");
    assert.equal((await chat("Remove the first item")).cart.items.length,0);
  });
  await t.test("web budget needs its own approval and never places an order",async()=>{
    const {api,chat}=await session(true);
    await api("cart/items",{dish_id:"D0153",constraints:{max_total:150}});
    assert.equal((await chat("Change my budget to ₹400")).awaiting_confirmation,"budget");
    await chat("no");
    assert.equal((await api("cart")).constraints.max_total,150);
    await chat("Change my budget to ₹400");
    assert.equal((await chat("yes")).cart.constraints.max_total,400);
    assert.equal((await chat("Actually make it two")).preview.total,296);
    assert.equal((await chat("Actually make it three")).tool_error,"BUDGET_EXCEEDED");
    assert.equal((await api("orders")).orders.length,0);
  });
  await t.test("time picks, comparative ETA, quantity and allergen carry-over",async()=>{
    const {chat,api}=await session();
    const breakfast=await chat("Suggest something for breakfast");
    assert(breakfast.numbered && breakfast.trace[0].input.meal==="breakfast");
    assert.match((await chat("What about the second option?")).reply,/Spice/);
    await api("cart/items",{dish_id:"D0017"});
    const faster=await chat("Replace this with something that arrives faster");
    assert(faster.swap && faster.options[0].eta_minutes<faster.cart.eta_minutes);
    const allergy=await chat("Mujhe dairy se allergy hai");
    assert.deepEqual(allergy.trace[0].input.constraints.exclude_allergens,["dairy"]);
    assert.equal((await chat("checkout")).preview.constraints.exclude_allergens[0],"dairy");
    assert.equal((await chat("Change my budget to ₹400")).awaiting_confirmation,null);
  });
  await t.test("meal suggestions respect quantities, active restrictions and named dishes",async()=>{
    const {chat}=await session();
    const r=await chat("Suggest dosa for breakfast for two under ₹700");
    assert.equal(r.servings,2);
    assert(r.options.length && r.options.every((d:{name:string;price:number})=>/dosa/i.test(d.name) && d.price*2<=700));
    const conflict=await chat("Show vegetarian chicken");
    assert(!conflict.preview && !conflict.order && /conflict/.test(conflict.reply));
  });
  await t.test("per-user and per-session limits stop paid dispatch while cart access works",async()=>{
    const {api,chat}=await session();
    for (const key of ["GENIE_SESSION_USD","GENIE_USER_USD"]) {
      const old = process.env[key];
      try {
        process.env[key]="0";
        await assert.rejects(api("chat",{message:"find noodles"}), /PERSONAL_BUDGET_REACHED/);
        assert.equal((await chat("view cart")).cart.total,0);
      } finally {
        if (old === undefined) delete process.env[key];
        else process.env[key]=old;
      }
    }
  });
}));
