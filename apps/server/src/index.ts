import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import express from "express";
import { existsSync } from "node:fs";
import { createDatabase } from "./db.ts";
import { createApp } from "./app.ts";
import { simulator } from "./commerce/orders.ts";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in the root .env file.");
const db = createDatabase(process.env.DATABASE_URL);
const worker = simulator(db);
const app = createApp(db, worker.schedule);
// Serve only Vite's public build. Keep API, health and MCP route handling first.
const web = fileURLToPath(new URL("../../web/dist/", import.meta.url));
if (process.env.NODE_ENV === "production" && !existsSync(web + "index.html")) {
  throw Error("Missing Genie build. Run npm run build from the repository root.");
}
app.use(express.static(web, { index: "index.html", dotfiles: "ignore" }));
worker.resume().catch(() => console.error("Unable to resume pending orders at startup"));

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, "0.0.0.0", () => console.log("Twiggy listening on port " + port));
process.once("SIGTERM", () => {
  server.close(async () => { await db.$disconnect(); process.exit(0); });
  setTimeout(() => server.closeAllConnections(), 10_000).unref();
});
