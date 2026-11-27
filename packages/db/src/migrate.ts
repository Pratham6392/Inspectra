import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "@inspectra/config";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./index";

loadEnvFile();

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const here = dirname(fileURLToPath(import.meta.url));
const { db, close } = createDb(url, { max: 1 });

// pgvector must exist before the patterns table is created.
await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
await migrate(db, { migrationsFolder: join(here, "..", "drizzle") });
await close();
console.log("Migrations applied.");
