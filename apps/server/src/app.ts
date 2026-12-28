import { speechRouter } from "./genie/transcribe.ts";
import express, { type ErrorRequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { Prisma } from "../../../generated/prisma/client.ts";
import type { Database } from "./db.ts";
import { hashPassword, matchesPassword, newSession, requireSession, webOnly } from "./auth.ts";
import { editableProfile, login, profile, profileData, readProfile, signup } from "./profile.ts";
import { commerceRoutes } from "./commerce/routes.ts";
import { CommerceError } from "./commerce/rules.ts";
import { mcpRouter } from "./mcp/http.ts";
import { chatRouter } from "./genie/routes.ts";
import type { ModelOptions } from "./genie/model.ts";

function throttle(limit: number) {
  return rateLimit({
    windowMs: 60_000, limit, standardHeaders: "draft-7", legacyHeaders: false,
    message: { error: "RATE_LIMITED" },
  });
}

export function createApp(db: Database, schedule?: (userId: string, orderId: string) => void, model?: ModelOptions) {
  const app = express();
  app.disable("x-powered-by");
  if (process.env.RENDER === "true") app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    if (_req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    res.set({
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    next();
  });
  app.use("/mcp", mcpRouter(db, schedule));
  app.get("/health", (_req, res) => res.json({ service: "twiggy", status: "ok" }));
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  }, express.json({ limit: "16kb" }));

  app.post("/api/auth/signup", throttle(10), async (req, res) => {
    const input = signup.parse(req.body);
    const { preferences, address } = profileData(input.profile);
    const { token, record } = newSession("WEB");
    const user = await db.user.create({
      data: {
        email: input.email, name: input.name, passwordHash: await hashPassword(input.password),
        profile: { create: preferences }, addresses: { create: address }, sessions: { create: record },
      },
      select: { id: true },
    });
    res.status(201).json({ token, user_id: user.id, expires_at: record.expiresAt });
  });

  app.post("/api/auth/login", throttle(15), async (req, res) => {
    const input = login.parse(req.body);
    const user = await db.user.findUnique({
      where: { email: input.email }, select: { id: true, passwordHash: true },
    });
    const valid = await matchesPassword(input.password, user?.passwordHash);
    if (!user || !valid) {
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    const { token, record } = newSession("WEB");
    await db.authSession.create({ data: { ...record, userId: user.id } });
    res.json({ token, user_id: user.id, expires_at: record.expiresAt });
  });

  app.post("/api/eval/token", throttle(120), async (req, res) => {
    const { preferences, address } = profileData(profile.parse(req.body));
    const { token, record } = newSession("EVAL");
    await db.user.create({
      data: {
        name: "Evaluation User", isTestUser: true, sessions: { create: record },
        profile: { create: preferences }, addresses: { create: address },
      },
      select: { id: true },
    });
    res.json({ token });
  });

  const auth = requireSession(db);
  app.post("/api/auth/logout", auth, async (_req, res) => {
    await db.authSession.update({ where: { id: res.locals.session.id }, data: { revokedAt: new Date() } });
    res.sendStatus(204);
  });

  app.post("/api/auth/tokens", auth, webOnly, throttle(20), async (_req, res) => {
    const { token, record } = newSession("MCP");
    const session = await db.authSession.create({
      data: { ...record, userId: res.locals.session.userId }, select: { id: true },
    });
    res.status(201).json({ token, token_id: session.id, expires_at: record.expiresAt });
  });

  app.get("/api/auth/tokens", auth, webOnly, async (_req, res) => {
    const sessions = await db.authSession.findMany({
      where: { userId: res.locals.session.userId, sessionType: "MCP", revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, createdAt: true, expiresAt: true }, orderBy: { createdAt: "desc" },
    });
    res.json({ tokens: sessions.map(s => ({ token_id: s.id, created_at: s.createdAt, expires_at: s.expiresAt })) });
  });

  app.delete("/api/auth/tokens/:id", auth, webOnly, async (req, res) => {
    const { count } = await db.authSession.updateMany({
      where: { id: z.uuid().parse(req.params.id), userId: res.locals.session.userId, sessionType: "MCP", revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!count) {
      res.status(404).json({ error: "TOKEN_NOT_FOUND" });
      return;
    }
    res.sendStatus(204);
  });

  app.get("/api/profile", auth, async (_req, res) => {
    res.json(await readProfile(db, res.locals.session.userId));
  });

  app.put("/api/profile", auth, webOnly, async (req, res) => {
    const userId = res.locals.session.userId;
    const input = editableProfile.parse(req.body);
    const { preferences, address } = profileData(input);
    await db.$transaction(async tx => {
      await tx.userProfile.update({ where: { userId }, data: preferences });
      // Keep the existing address unless one is supplied or the delivery city changes.
      await tx.address.updateMany({
        where: { userId, isDefault: true, ...(input.address ? {} : { city: { not: input.city } }) },
        data: address,
      });
      await tx.orderConfirmation.updateMany({
        where: { userId, status: { in: ["PENDING", "EXTRA_CONFIRMATION_REQUIRED"] } },
        data: { status: "INVALIDATED" },
      });
    });
    res.json(await readProfile(db, userId));
  });

  app.use("/api/transcribe", auth, throttle(6), speechRouter(db,model));
  app.use("/api/chat", auth, throttle(20), chatRouter(db, model));
  app.use("/api", auth, commerceRoutes(db, schedule));
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof CommerceError) {
      res.status(error.status).json({ error: error.code, details: error.details });
    } else if (error instanceof z.ZodError) {
      res.status(400).json({ error: "INVALID_INPUT", issues: error.issues.map(i => ({
        field: i.path.join("."), message: i.message,
      })) });
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      res.status(409).json({ error: "ACCOUNT_CONFLICT" });
    } else if (error.type === "encoding.unsupported" || error.type === "entity.parse.failed" || error.type === "entity.too.large") {
      res.status(error.status).json({ error: "INVALID_BODY" });
    } else {
      console.error("Request failed", error.name, error.code);
      res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  };
  app.use(errors);
  return app;
}
