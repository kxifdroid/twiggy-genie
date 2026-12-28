import { chatModels, type ChatModel } from "../../../personal.ts";
import type { Database } from "../db.ts";
import { CommerceError } from "../commerce/rules.ts";

export const modelId = "gpt-5.4-nano";
// Standard pricing in cents per million tokens. Count cached inputs at full price.
export const estimate = (input: number, output: number) => (input * 20 + output * 125) / 100_000_000;
export const outputLimit = 600;
export const inputReserve = 32_000;
const ledger = "genie:" + modelId;
export const speechModel = "gpt-4o-mini-transcribe";
const rates: Record<ChatModel,[number,number]> = {
  "gpt-5.4-nano":[0.20,1.25], "gpt-5-mini":[0.25,2], "gpt-5.4-mini":[0.75,4.5],
  "gpt-5.2":[1.75,14], "gpt-5.4":[2.50,15],
};
const speechLedger = "genie:" + speechModel;
// Conservatively count the short text prompt at the audio rate too.
function costOf(name: string | null, input: number, output: number) {
  if (name?.startsWith("personal:")) {
    const model = chatModels.find(id => name === "personal:" + id);
    if (model) {
      const [prompt, completion] = rates[model];
      return (prompt * input + completion * output) / 1_000_000;
    }
  }
  if (name === speechLedger || name==="personal:"+speechModel) return (3 * input + 5 * output) / 1_000_000;
  return name === previousLedger ? (input + 8 * output) / 4_000_000 : estimate(input, output);
}
const previousLedger = "genie:gpt-5-mini";
export type Usage = { input_tokens: number; output_tokens: number; model_calls: number; estimated_usd: number };

export async function metered<T extends { input: number; output: number }>(
  db: Database, conversationId: string | null, usage: Usage, call: () => Promise<T>,
  session?: Pick<Express.Locals["session"], "id" | "userId">,
  recordingId?: string, personalModel?: ChatModel,
): Promise<T> {
  const toolName = personalModel ? "personal:"+(recordingId ? speechModel : personalModel) : recordingId ? speechLedger : ledger;
  const scope = personalModel ? [...chatModels,speechModel].map(id=>"personal:"+id) : [ledger,speechLedger];
  const inputTokens = recordingId ? 1000 : inputReserve;
  const outputTokens = recordingId ? 2000 : outputLimit;
  const reserved = costOf(toolName, inputTokens, outputTokens);
  const cap = Number(process.env.GENIE_BUDGET_USD ?? 1);
  // Reserve before dispatch. Concurrent users share the same application allowance.
  const entry = await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72816302)`;
    const totals = personalModel ? [] : await tx.message.groupBy({
      by: ["toolName"], where: { toolName: { in: [ledger, previousLedger, speechLedger] } },
      _sum: { inputTokens: true, outputTokens: true },
    });
    const spent = totals.reduce((sum, { toolName, _sum }) => {
      const input = _sum.inputTokens ?? 0, output = _sum.outputTokens ?? 0;
      return sum + costOf(toolName, input, output);
    }, 0);
    if (!personalModel && (!Number.isFinite(cap) || spent + reserved > cap))
      throw new CommerceError("GENIE_BUDGET_REACHED", 429);
    if (session) {
      const personal = await tx.message.groupBy({
        by:["toolName","toolCallId"], where:{ toolName:{in:scope}, conversation:{ userId:session.userId } },
        _sum:{ inputTokens:true, outputTokens:true },
      });
      let userCost = 0, sessionCost = 0;
      for (const row of personal) {
        const cost = costOf(row.toolName, row._sum.inputTokens ?? 0, row._sum.outputTokens ?? 0);
        userCost += cost;
        if (row.toolCallId === session.id) sessionCost += cost;
      }

      if (!(userCost + reserved <= Number(personalModel ? (process.env.GENIE_PERSONAL_USER_USD ?? .25) : (process.env.GENIE_USER_USD ?? .05))) ||
          !(sessionCost + reserved <= Number(personalModel ? (process.env.GENIE_PERSONAL_SESSION_USD ?? .10) : (process.env.GENIE_SESSION_USD ?? .025))))
        throw new CommerceError("PERSONAL_BUDGET_REACHED", 429);
    }
    if (recordingId && session) {
      if (await tx.message.findFirst({where:{toolName, toolCallId:session.id,
        toolInput:{path:["recordingId"],equals:recordingId}},select:{id:true}}))
        throw new CommerceError("DUPLICATE_RECORDING",409);
      conversationId = (await tx.conversation.create({data:{userId:session.userId},select:{id:true}})).id;
    }
    if (!conversationId) throw new Error("Missing usage owner");
    return tx.message.create({ data: {
      ...(recordingId && {toolInput:{recordingId}}),
      conversationId, role: "TOOL", toolName, toolCallId: session?.id, content: "Usage reserved",
      inputTokens, outputTokens,
    } });
  });
  // If the provider disconnects without usage, the full reservation stays charged locally.
  const result = await call().catch(async error => {
    // A rejected request never generated tokens. Preserve reservations on ambiguous failures.
    if (error instanceof CommerceError && [400, 401, 403, 404, 429].includes(Number(error.details.provider_status))) {
      await db.message.update({ where: { id: entry.id }, data: {
        content: "Request rejected", inputTokens: 0, outputTokens: 0,
      } });
    }
    throw error;
  });
  await db.message.update({ where: { id: entry.id }, data: {
    content: "Usage recorded", inputTokens: result.input, outputTokens: result.output,
  } });
  usage.model_calls++;
  usage.input_tokens += result.input;
  usage.output_tokens += result.output;
  usage.estimated_usd = costOf(toolName, usage.input_tokens, usage.output_tokens);
  return result;
}
