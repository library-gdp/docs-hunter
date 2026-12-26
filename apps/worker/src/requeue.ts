import { Pool } from "pg";
import { requeueInterrupted } from "./queue";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL required");
const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
  statement_timeout: 30000,
});
try {
  console.info(`Requeued interrupted jobs: ${await requeueInterrupted(db)}`);
} finally {
  await db.end();
}
