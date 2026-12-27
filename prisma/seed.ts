import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";
import { seedCatalogue } from "./import.ts";

const connectionString = process.env.DIRECT_URL;
if (!connectionString) throw new Error("Set DIRECT_URL in .env before seeding.");

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

try {
  await seedCatalogue(db);
} finally {
  await db.$disconnect();
}

