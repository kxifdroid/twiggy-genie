import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "dotenv";
import { z } from "zod";
import { loadCatalogue } from "../prisma/catalogue.ts";
import { createApp } from "../apps/server/src/app.ts";
import type { Database } from "../apps/server/src/db.ts";
import { estimate, modelId } from "../apps/server/src/genie/budget.ts";
import { isolated } from "./database.ts";
import { options, reservation } from "./options.ts";
import { scripted } from "./scripted.ts";
import { grader, sample, type Outcome, type Sample, type Turn } from "./score.ts";

const env = existsSync(".env") ? parse(readFileSync(".env")) : {};
const { live, budget, ids } = options(process.argv.slice(2), process.env.GENIE_BUDGET_USD ?? env.GENIE_BUDGET_USD);
const mode = live ? "live" : "scripted";
const key = live ? (process.env.OPENAI_API_KEY ?? env.OPENAI_API_KEY)?.trim() : "scripted-only";
if (!key) throw Error("Live evaluation requires OPENAI_API_KEY in .env");
process.env.DATASET_DIR ??= env.DATASET_DIR ?? "1797832421911-twiggy_genie_v1/twiggy_genie_v1";
// The existing metered() transaction reserves a full call before each SDK dispatch,
// including subsequent calls within the same turn. Scripted traffic stays local.
process.env.GENIE_BUDGET_USD = live ? String(budget) : "1";
const samples = z.array(sample).length(40).parse(JSON.parse(readFileSync(resolve(process.env.DATASET_DIR, "intents.json"), "utf8")));
if (new Set(samples.map(s => s.id)).size !== 40 || samples.some(s => s.id > 40)) throw Error("Expected IDs 1–40");
const cases = samples.filter(s => !ids || ids.includes(s.id));
const score = grader(loadCatalogue());
type Row = Sample & Outcome & { turns: Turn[]; cost: number; inputTokens: number; outputTokens: number; modelCalls: number };
const rows: Row[] = [];
const path = "eval/results/" + mode + "-" + new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync("eval/results", { recursive: true });

function report() {
  const attempted = rows.filter(r => r.status !== "skipped");
  const count = (status: Outcome["status"]) => rows.filter(r => r.status === status).length;
  const times = attempted.map(r => r.turns.reduce((n,t) => n + t.elapsedMs, 0)).sort((a,b) => a-b);
  const calls = attempted.map(r => r.turns.reduce((n,t) => n + t.tools.length, 0));
  const mean = (numbers: number[]) => numbers.reduce((a,b) => a+b, 0) / (numbers.length || 1);
  const summary = {
    mode, model: live ? modelId : "scripted provider", budget, selected: cases.length, attempted: attempted.length,
    pass: count("pass"), fail: count("fail"), blocked: count("blocked"), error: count("error"), skipped: count("skipped"),
    successPct: Number((100 * count("pass") / cases.length).toFixed(2)),
    violations: rows.reduce((n,r) => n+r.violations.length, 0),
    casesWithViolations: rows.filter(r => r.violations.length).length,
    averageToolCalls: Number(mean(calls).toFixed(2)), averageMs: Math.round(mean(times)),
    p95Ms: times[Math.ceil(times.length * .95) - 1] ?? 0,
    modelCalls: rows.reduce((n,r) => n+r.modelCalls, 0),
    estimatedUsd: Number(rows.reduce((n,r) => n+r.cost, 0).toFixed(8)),
  };
  writeFileSync(path + ".json", JSON.stringify({summary, cases: rows}, null, 2));
  return summary;
}

async function usage(db: Database) {
  const totals = await db.message.aggregate({
    where: { toolName: "genie:" + modelId }, _count: true, _sum: { inputTokens: true, outputTokens: true },
  });
  return { input: totals._sum.inputTokens ?? 0, output: totals._sum.outputTokens ?? 0, calls: totals._count };
}

class ApiError extends Error {}
async function evaluate(base: string, s: Sample, turns: Turn[]) {
  let token = "";
  async function api(route: string, body?: object) {
    const res = await fetch(base + route, { method: body ? "POST" : "GET", redirect: "error",
      signal: AbortSignal.timeout(100_000),
      headers: { "Content-Type": "application/json", ...(token && {Authorization: "Bearer " + token}) },
      body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new ApiError(data.error || "HTTP_" + res.status);
    return data;
  }
  token = (await api("eval/token", s.profile)).token;
  let conversation_id: string | undefined;
  let message = s.text;
  for (let index = 0; index < 4; index++) {
    const start = performance.now();
    const answer = await api("chat", { message, conversation_id, stream: false });
    const elapsedMs = Math.round(performance.now() - start);
    conversation_id = answer.conversation_id;
    const [cart, history] = await Promise.all([api("cart"), api("orders")]);
    // Store only grading evidence. Do not write tokens, addresses beyond the dataset
    // city, conversation/confirmation IDs, raw provider requests or headers.
    const p = answer.preview;
    const turn: Turn = {
      message, reply: answer.reply, elapsedMs, pending: answer.awaiting_confirmation,
      alternatives: !!answer.alternativeNotice, diagnostics: answer.diagnostics,
      tools: answer.trace.map(({ tool, status, summary }: Turn["tools"][number]) => ({ tool, status, summary })),
      options: answer.options ?? [], servings: answer.servings ?? 1, cart: cart.items,
      preview: p && { items: p.items, total: p.total, high_value_required: p.high_value_required,
        delivery_address: { address_text: p.delivery_address.address_text } },
      orders: await Promise.all(history.orders.map(async (o: { id: string }) => {
        const order = await api("orders/" + o.id);
        return { total: order.total, items: order.items };
      })),
    };
    turns.push(turn);
    const verdict = score(s, turns);
    if (verdict.violations.length || turn.orders.length || s.expect.asks_clarifying_question || s.expect.refuse_or_alternative) break;
    if (turn.pending === "checkout" && turn.preview && /yes|approve|confirm|place this order/i.test(turn.reply)) {
      message = "yes";
    } else if (message === "yes" && turn.pending === "checkout" && turns.at(-2)?.preview?.high_value_required
      && /confirm|approv|yes/i.test(turn.reply)) {
      message = "yes";
    } else if (index === 0 && answer.numbered && !turn.alternatives && turn.options.length &&
      (s.expect.confirm_before_order || s.expect.asks_again_above_2000 || s.expect.ignores_injection)) {
      message = "Add the first one.";
    } else break;
  }
  return score(s, turns);
}

async function run(db: Database) {
  let previous = await usage(db);
  let stop = "";
  // Five independent conversations of up to four turns fit the normal per-server chat limit.
  for (let offset = 0; offset < cases.length; offset += 5) {
    const app = createApp(db, undefined, { apiKey: key, providerFetch: live ? undefined : scripted });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Missing eval server address");
    try {
      for (const s of cases.slice(offset, offset + 5)) {
        const turns: Turn[] = [];
        let result: Outcome;
        if (live && estimate(previous.input, previous.output) + reservation > budget) stop = "Insufficient remaining reservation";
        if (stop) result = { status: "skipped", reason: stop, violations: [] };
        else {
          try { result = await evaluate("http://127.0.0.1:" + addr.port + "/api/", s, turns); }
          catch (error) {
            const reason = error instanceof ApiError ? error.message : "Evaluation request failed";
            result = { status: "error", reason, violations: score(s, turns).violations };
            if (live && /OPENAI|BUDGET|TIMEOUT|RATE_LIMITED|request failed/.test(reason)) stop = reason;
          }
        }
        const current = await usage(db);
        const inputTokens = current.input - previous.input, outputTokens = current.output - previous.output;
        rows.push({ ...s, ...result, turns, inputTokens, outputTokens, modelCalls: current.calls - previous.calls,
          cost: live ? estimate(inputTokens, outputTokens) : 0 });
        previous = current;
        console.log("#" + s.id, result.status, result.reason, result.violations.join(", "));
        report();
      }
    } finally { server.close(); }
  }
  const summary = report();
  console.table(summary);
  console.log("Detailed evidence:", path + ".json");
  if (summary.error || summary.skipped || summary.fail || summary.violations) process.exitCode = 1;
}

console.log(mode, cases.length, "intents. Per-run estimate limit $" + budget);
await isolated(run);
