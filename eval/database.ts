import EmbeddedPostgres from "embedded-postgres";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { createDatabase, type Database } from "../apps/server/src/db.ts";
import { seedCatalogue } from "../prisma/import.ts";

// No connection string option: the harness can only migrate its own disposable cluster.
export async function isolated<T>(run: (db: Database) => Promise<T>) {
  const host = "127.0.0.1";
  const probe = createServer().listen(0, host);
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw Error("No local port");
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const password = randomBytes(24).toString("hex");
  const databaseDir = await mkdtemp(join(tmpdir(), "twiggy-eval-"));
  const pg = new EmbeddedPostgres({
    databaseDir, port, user: "postgres", password,
    authMethod: "scram-sha-256", persistent: false, initdbFlags: ["--locale=C", "--encoding=UTF8"],
    postgresFlags: ["-h", host], onLog: () => {},
  });
  await pg.initialise();
  // The embedded runner uses taskkill on Windows, which can leave orphan
  // workers holding its pipes open. Use PostgreSQL's own shutdown protocol.
  const platformPackage = "@embedded-postgres/windows-x64";
  const ctl = process.platform === "win32" ? (await import(platformPackage)).pg_ctl : undefined;
  if (ctl) execFileSync(ctl, ["-D", databaseDir, "-l", join(databaseDir, "postgres.log"),
    "-o", "-h " + host + " -p " + port, "-w", "start"], { windowsHide: true, stdio: "ignore" });
  else await pg.start();
  const db = createDatabase("postgresql://postgres:" + password + "@" + host + ":" + port + "/postgres");
  try {
    const client = pg.getPgClient("postgres", host);
    await client.connect();
    try {
      const dir = "prisma/migrations";
      for (const name of (await readdir(dir)).filter(n => /^\d/.test(n)).sort()) {
        await client.query(await readFile(join(dir, name, "migration.sql"), "utf8"));
      }
    } finally { await client.end(); }
    await seedCatalogue(db);
    return await run(db);
  } finally {
    try { await db.$disconnect(); } finally {
      if (ctl) {
        execFileSync(ctl, ["-D", databaseDir, "-m", "fast", "-w", "stop"], { windowsHide: true });
        await rm(databaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } else await pg.stop();
    }
  }
}
