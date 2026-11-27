import "server-only";
import { createDb, type Database } from "@inspectra/db";
import { PostgresTraceStore } from "@inspectra/storage";
import { env } from "./env";

// Reuse one pool across hot reloads in development.
const globalForDb = globalThis as unknown as { inspectraDb?: Database };

export const db: Database = globalForDb.inspectraDb ?? createDb(env.DATABASE_URL, { max: 10 }).db;
if (process.env.NODE_ENV !== "production") globalForDb.inspectraDb = db;

export const traceStore = new PostgresTraceStore(db);
