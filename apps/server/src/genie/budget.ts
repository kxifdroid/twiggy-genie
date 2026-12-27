import type { Database } from "../db.ts";
import { CommerceError } from "../commerce/rules.ts";

export const modelId = "gpt-5.4-nano";
// Standard pricing in cents per million tokens. Count cached inputs at full price.
export const estimate = (input: number, output: number) => (input * 20 + output * 125) / 100_000_000;
export const outputLimit = 600;
export const inputReserve = 32_000;
const ledger = "genie:" + modelId;
const previousLedger = "genie:gpt-5-mini";
export type Usage = { input_tokens: number; output_tokens: number; model_calls: number; estimated_usd: number };

export async function metered<T extends { input: number; output: number }>(
  db: Database, conversationId: string, usage: Usage, call: () => Promise<T>,
  session?: Pick<Express.Locals["session"], "id" | "userId">,
): Promise<T> {
  const cap = Number(process.env.GENIE_BUDGET_USD ?? 1);
  // Reserve before dispatch. Concurrent users share the same application allowance.
  const entry = await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72816302)`;
    const totals = await tx.message.groupBy({
      by: ["toolName"], where: { toolName: { in: [ledger, previousLedger] } },
      _sum: { inputTokens: true, outputTokens: true },
    });
    const spent = totals.reduce((sum, { toolName, _sum }) => {
      const input = _sum.inputTokens ?? 0, output = _sum.outputTokens ?? 0;
      return sum + (toolName === previousLedger ? (input + 8 * output) / 4_000_000 : estimate(input, output));
    }, 0);
    if (!Number.isFinite(cap) || spent + estimate(inputReserve, outputLimit) > cap)
      throw new CommerceError("GENIE_BUDGET_REACHED", 429);
    if (session) {
      const personal = await tx.message.groupBy({
        by:["toolCallId"], where:{ toolName:ledger, conversation:{ userId:session.userId } },
        _sum:{ inputTokens:true, outputTokens:true },
      });
      let userCost = 0, sessionCost = 0;
      for (const row of personal) {
        const cost = estimate(row._sum.inputTokens ?? 0, row._sum.outputTokens ?? 0);
        userCost += cost;
        if (row.toolCallId === session.id) sessionCost += cost;
      }
      const reserved = estimate(inputReserve, outputLimit);
      if (!(userCost + reserved <= Number(process.env.GENIE_USER_USD ?? 0.05)) ||
          !(sessionCost + reserved <= Number(process.env.GENIE_SESSION_USD ?? 0.025)))
        throw new CommerceError("PERSONAL_BUDGET_REACHED", 429);
    }
    return tx.message.create({ data: {
      conversationId, role: "TOOL", toolName: ledger, toolCallId: session?.id, content: "Usage reserved",
      inputTokens: inputReserve, outputTokens: outputLimit,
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
  usage.estimated_usd = estimate(usage.input_tokens, usage.output_tokens);
  return result;
}
