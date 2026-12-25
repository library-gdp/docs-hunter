import { runner } from "node-pg-migrate";
import { fileURLToPath } from "node:url";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL required");
await runner({
  databaseUrl: process.env.DATABASE_URL,
  dir: fileURLToPath(new URL("../migrations", import.meta.url)),
  direction: "up",
  migrationsTable: "worker_migrations",
});
