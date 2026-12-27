import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { requireSession } from "../auth.ts";
import type { Database } from "../db.ts";
import { createTwiggyMcp } from "./tools.ts";

export function mcpRouter(db: Database, schedule?: (uid: string, orderId: string) => void) {
  const router = express.Router();
  const origins = new Set((process.env.MCP_ALLOWED_ORIGINS ?? "http://localhost:6274,http://127.0.0.1:6274")
    .split(",").map(value => value.trim()).filter(Boolean));
  router.all("/", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.headers.origin !== undefined && !origins.has(req.headers.origin)) {
      res.status(403).json({ error: "ORIGIN_DENIED" });
      return;
    }
    next();
  }, requireSession(db), (req, res, next) => {
    if (req.method !== "POST") {
      res.set("Allow", "POST").sendStatus(405);
      return;
    }
    next();
  }, express.json({ limit: "64kb" }), async (req, res) => {
    // One transport per request. All durable state lives in the authenticated user's database records.
    const server = createTwiggyMcp(db, res.locals.session.userId, schedule);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, enableJsonResponse: true,
    });
    res.once("close", () => { void server.close().catch(() => console.error("MCP transport cleanup failed")); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  return router;
}
