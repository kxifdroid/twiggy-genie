import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { isolated } from "../eval/database.ts";
import { createApp } from "../apps/server/src/app.ts";
import { normalize } from "../apps/server/src/genie/language.ts";
import { parseSearch } from "../apps/server/src/commerce/search.ts";
import { validateRecording } from "../apps/server/src/genie/transcribe.ts";
import { wav, upload } from "../apps/web/src/record.ts";
import { speechError } from "../apps/web/src/transcript.ts";

const audio = wav(new Float32Array(48000).fill(0.1),48000);

test("mixed language terms, greetings and restrictions",()=>{
  const parse=(q:string)=>parseSearch(normalize(q).message);
  for(const word of ["kuch","Kuchh","kucch","kch","कुछ"]) {
    const parsed=parse("hello bhai "+word+" spicy dikhao 300 ke andar");
    assert.equal(parsed.term,"");
    assert.deepEqual(parsed.rules,{max_total:300,min_spice_level:4});
  }
  assert.equal(parse("Bhai spicy veg kuch dikhao 300 ke andar.").rules.diet,"veg");
  assert.equal(parse("Hello bhai Kuchh spicy paneer tikka dikhao 300 ke andar").term,"paneer tikka");
  assert.equal(parse("मुझे बिना प्याज और लहसुन का खाना चाहिए।").rules.diet,"jain");
  assert.equal(parse("मुझे मूंगफली से एलर्जी है।").rules.exclude_allergens?.[0],"peanut");
  assert.deepEqual(parse("Mujhe peanuts aur dairy se allergy hai").rules.exclude_allergens?.sort(),["dairy","peanut"]);
  assert.equal(parse("Spicy three hundred ke andar dikhao").rules.max_total,300);
  assert.equal(parse("₹500 se zyada nahi hona chahiye").rules.max_total,500);
  assert.equal(parse("₹500 se zyada nahi chahiye").rules.max_total,500);
  assert.equal(parse("भाई कुछ तीखा दिखाओ तीन सौ के अंदर").rules.max_total,300);
  assert.equal(parse("Do paneer butter masala add karo.").servings,2);
  assert.equal(parse("दो पनीर बटर मसाला ऐड करो").term,"paneer butter masala");
  assert.equal(normalize("Pehla wala add karo").message,"add the first one");
  assert.equal(normalize("Haan order place karo").message,"approve order");
  assert(normalize("Haan order place karo?").ambiguous);
  assert(normalize("hello bhai yes").ambiguous);
  assert.equal(parse("Find spicy dosa under ₹300").term,"dosa");
});

test("WAV validation, duration, silence, permission and cancellation",async()=>{
  assert.equal(audio.byteLength,32044);
  validateRecording(Buffer.from(audio));
  const clip=Buffer.from(wav(new Float32Array(44100*16).fill(.2),44100));
  assert.equal(clip.length,480044);
  validateRecording(clip);
  assert.throws(()=>validateRecording(Buffer.concat([clip,Buffer.alloc(2)])));
  for(const offset of [0,4,8,16,20,22,24,28,32,34,36,40]) {
    const corrupt=Buffer.from(clip);
    corrupt[offset]^=1;
    assert.throws(()=>validateRecording(corrupt));
  }
  assert.throws(()=>validateRecording(Buffer.from(wav(new Float32Array(44100),44100))));
  assert.match(speechError("audio-capture"),/microphone/);
  assert.match(speechError("not-allowed"),/denied/);
  assert.match(speechError("network"),/Cloud|cloud/);
  await assert.rejects(upload(audio,"auto","test",AbortSignal.abort()),{name:"AbortError"});
});

test("authenticated speech fallback shares budgets and exact Delhi search works over MCP",async t=>isolated(async db=>{
  let calls=0;
  const server=createApp(db,undefined,{apiKey:"mock",providerFetch:async(url,init)=>{
    calls++;
    assert.equal(String(url),"https://api.openai.com/v1/audio/transcriptions");
    const body=init?.body as FormData;
    assert.equal(body.get("language"),null);
    assert.equal((body.get("file") as Blob).size,audio.byteLength);
    return Response.json({text:"hello bhai Kuchh spicy dikhao 300 ke andar",usage:{input_tokens:55,output_tokens:12}});
  }}).listen(0,"127.0.0.1");
  t.after(()=>{server.close()});
  await once(server,"listening");
  const addr=server.address();
  assert(addr&&typeof addr!=="string");
  const base="http://127.0.0.1:"+addr.port+"/api/";
  let token="";
  const post=async(path:string,data:object)=>fetch(base+path,{method:"POST",headers:{
    "Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(data)});
  const id=crypto.randomUUID();
  const send=(consent="yes",key:string=id,body=audio)=>fetch(base+"transcribe?language=mixed",{method:"POST",body,
    headers:{Authorization:"Bearer "+token,"Content-Type":"audio/wav","X-Voice-Consent":consent,"X-Recording-Id":key}});
  assert.equal((await send()).status,401);
  token=(await (await post("eval/token",{diet:"veg",city:"Delhi",budget:500,allergens:["peanut"]})).json()).token;
  assert.equal((await send("no")).status,400);
  assert.equal((await send("yes",id,audio.slice(0,300))).status,400);
  assert.equal(calls,0);
  const pair=await Promise.all([send(),send()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const result=await pair.find(r=>r.ok)!.json();
  assert.equal(result.usage.estimated_usd,.000225);
  assert.equal(calls,1);
  assert.equal(await db.order.count(),0);
  for(const key of ["GENIE_SESSION_USD","GENIE_USER_USD"]) {
    const old=process.env[key];
    process.env[key]="0.0131";
    try {assert.equal((await (await send("yes",crypto.randomUUID())).json()).error,"PERSONAL_BUDGET_REACHED");}
    finally {if(old===undefined) delete process.env[key]; else process.env[key]=old;}
  }
  const a=await (await post("chat",{message:result.text,stream:false})).json();
  assert(a.options?.length);
  for(const d of a.options) assert(d.price<=300 && d.spice_level>=4 && d.veg_type==="veg" && !d.allergens.includes("peanut"));
  const b=await (await post("chat",{message:"Chicken nahi chahiye",conversation_id:a.conversation_id})).json();
  assert(!b.order && !b.preview && /parhez/.test(b.reply));
  const dinner=await (await post("chat",{message:"i want dinner under 500",stream:false})).json();
  assert.equal(dinner.options.length,3);
  const seen=new Set<string>();
  for(const page of [dinner,await (await post("chat",{message:"give me more options",
      conversation_id:dinner.conversation_id,stream:false})).json()]){
    assert(!page.preview && !page.awaiting_confirmation);
    assert.deepEqual(page.trace.map((x:{tool:string})=>x.tool),["search_restaurants"]);
    assert.equal(page.trace[0].input.constraints.max_total,500);
    assert.equal(page.trace[0].input.meal,"dinner");
    assert(page.options.length);
    for(const d of page.options) {
      assert(!seen.has(d.dish_id) && d.price<=500 && !d.allergens.includes("peanut"));
      seen.add(d.dish_id);
    }
  }
  const cart=await fetch(base+"cart",{headers:{Authorization:"Bearer "+token}});
  assert.equal((await cart.json()).items.length,0);
  const selection={result_id:dinner.result_id,dish_id:dinner.options[0].dish_id};
  assert(selection.result_id);
  const click=async(conversation_id:string,pick=selection)=>(await post("chat",{message:"Add this dish",
    selection:pick,conversation_id})).json();
  assert(!(await click(a.conversation_id)).preview);
  assert(!(await click(dinner.conversation_id,{...selection,dish_id:"D9999"})).preview);
  const picked=await click(dinner.conversation_id);
  assert.equal(picked.preview.items[0].dish_id,selection.dish_id);
  assert.equal(picked.preview.constraints.max_total,500);
  assert.equal(picked.awaiting_confirmation,"checkout");
  assert.equal((await click(dinner.conversation_id)).cart.items[0].quantity,1);
  assert.equal(await db.order.count(),0);
  assert.equal(calls,1);
}));
