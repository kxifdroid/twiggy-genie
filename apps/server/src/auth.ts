import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { SessionType } from "../../../generated/prisma/client.ts";
import type { Database } from "./db.ts";

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 },
      (err, key) => err ? reject(err) : resolve(key));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return "scrypt-v1$" + salt + "$" + (await derive(password, salt)).toString("hex");
}

export async function matchesPassword(password: string, stored?: string | null) {
  const [version, salt, hash] = stored?.split("$") ?? [];
  // Do the same expensive work for unknown email addresses.
  const key = await derive(password, salt || "0".repeat(32));
  const expected = Buffer.from(hash || "0".repeat(128), "hex");
  return version === "scrypt-v1" && expected.length === key.length && timingSafeEqual(key, expected);
}

const lifetimeHours = { WEB: 24, MCP: 168, EVAL: 2 };
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export function newSession(sessionType: SessionType) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + lifetimeHours[sessionType] * 3600000);
  return { token, record: { tokenHash: digest(token), sessionType, expiresAt } };
}

// Shared by HTTP routes and the MCP transport.
export async function authenticate(db: Database, header?: string) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? "");
  if (!match) return null;
  return db.authSession.findFirst({
    where: { tokenHash: digest(match[1]), revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, userId: true, sessionType: true },
  });
}

declare global {
  namespace Express {
    interface Locals {
      session: NonNullable<Awaited<ReturnType<typeof authenticate>>>;
    }
  }
}

export function requireSession(db: Database): RequestHandler {
  return async (req, res, next) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) {
      res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "UNAUTHENTICATED" });
      return;
    }
    res.locals.session = session;
    next();
  };
}

export const webOnly: RequestHandler = (_req, res, next) => {
  if (res.locals.session.sessionType !== "WEB") {
    res.status(403).json({ error: "WEB_SESSION_REQUIRED" });
    return;
  }
  next();
};
