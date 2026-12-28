import { requestAI } from "./personal.ts";
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Database } from "../db.ts";
import { CommerceError } from "../commerce/rules.ts";
import { memory, respond } from "./agent.ts";
import type { ModelOptions } from "./model.ts";
import { GenieMcp } from "./mcp.ts";
import { Prisma } from "../../../../generated/prisma/client.ts";

const input = z.strictObject({
  message: z.string().trim().min(1).max(1000),
  conversation_id: z.uuid().optional(),
  selection: z.strictObject({result_id:z.uuid(),dish_id:z.string().regex(/^D\d{4}$/)}).optional(),
  stream: z.boolean().default(false),
});

export function chatRouter(db: Database, options: ModelOptions = {}) {
  const router = Router();
  const busy = new Set<string>();
  router.post("/", async (req, res) => {
    const { message, conversation_id, stream, selection } = input.parse(req.body);
    if (selection && !conversation_id) throw new CommerceError("INVALID_INPUT",400);
    const ai = requestAI(req,options);
    if (/\bsk-[\w-]{20,}/.test(message)) throw new CommerceError("KEY_IN_CHAT",400);
    const { userId } = res.locals.session;
    if (busy.has(userId)) throw new CommerceError("CHAT_BUSY");
    busy.add(userId);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
    res.once("close", () => controller.abort());
    const emit = (event: string, data: unknown) => {
      if (stream && !res.destroyed) res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
    };
    // Never derive the bearer token destination from a client-controlled Host header.
    const url = new URL("http://127.0.0.1:" + req.socket.localPort + "/mcp");
    const mcp = new GenieMcp(url, req.headers.authorization!, emit, signal);
    let stage = "load_conversation";
    try {
      const conversation = conversation_id
        ? await db.conversation.findFirst({ where: { id: conversation_id, userId } })
        : await db.conversation.create({ data: { userId, title: message.slice(0, 80) } });
      if (!conversation) throw new CommerceError("CONVERSATION_NOT_FOUND", 404);
      const id = conversation.id;
      stage = "read_context";
      const context = memory.parse(conversation.context);
      // Consume the previous prompt before processing another turn, even if the provider fails.
      if (context.pending) {
        stage = "claim_confirmation";
        const { pending, ...rest } = context;
        const claimed = await db.conversation.updateMany({
          where: { id, userId, updatedAt: conversation.updatedAt }, data: { context: rest },
        });
        if (!claimed.count) throw new CommerceError("CHAT_BUSY");
      }
      if (stream) {
        res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
        res.flushHeaders();
        emit("conversation", { conversation_id: id });
      }
      const usage = { input_tokens: 0, output_tokens: 0, estimated_usd: 0, model_calls: 0 };
      stage = "respond";
      const answer = await respond({ db, userId, session:res.locals.session, conversationId: id, message, selection, context, signal, mcp, options:ai, usage, emit });
      // Only issued recommendation cards are selectable. Never trust client quantities or filters.
      const result = "numbered" in answer && answer.numbered && !context.swap && context.options?.length ?
        {id:randomUUID(),toolOutput:{dishIds:context.options.map(d=>d.dish_id),
          servings:context.servings ?? 1, constraints:context.constraints ?? {}}} : undefined;
      stage = "save_conversation";
      const now = Date.now();
      await db.conversation.update({
        where: { id }, data: { context, messages: { create: [
          { role: "USER", content: message, createdAt: new Date(now - 1) },
          ...mcp.trace.map(t => ({ role: "TOOL" as const, toolName: t.tool, content: t.summary, latencyMs: t.latency_ms })),
          { role: "ASSISTANT", content: answer.reply, createdAt: new Date(now), ...result },
        ] } },
      });
      const body = { conversation_id: id, result_id:result?.id, ...answer, awaiting_confirmation: context.pending?.kind ?? null,
        trace: mcp.trace, usage };
      if (stream) {
        emit("done", body);
        res.end();
      } else res.json(body);
    } catch (e) {
      const details = {
        stage, last_tool: mcp.trace.at(-1)?.tool,
        database_code: e instanceof Prisma.PrismaClientKnownRequestError ? e.code : undefined,
        invalid_fields: e instanceof z.ZodError ? e.issues.map(i => i.path.join(".")) : undefined,
      };
      if (!(e instanceof CommerceError)) console.warn("Genie turn failed", details);
      const error = e instanceof CommerceError ? e : new CommerceError(signal.aborted ? "CHAT_TIMEOUT" :
        details.database_code ? "CHAT_DATABASE_ERROR" : "CHAT_FAILED", 502, details);
      if (res.headersSent) {
        emit("error", { error: error.code, details: error.details });
        res.end();
      } else throw error;
    } finally {
      busy.delete(userId);
      await mcp.close().catch(() => {});
    }
  });
  return router;
}
