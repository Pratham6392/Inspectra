import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

/**
 * Loads the repo-root `.env` once, so every app reads the same file
 * regardless of the directory it was started from.
 */
let envLoaded = false;
export function loadEnvFile(startDir: string = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

const shared = {
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
};

const ai = {
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional().default(""),
  JUDGE_MODEL: z.string().default("gemini-3.5-flash"),
  JUDGE_FALLBACK_MODEL: z.string().default("gemini-3.5-flash-lite"),
  /** Cheap model that screens every trace first; only fails go to JUDGE_MODEL. Blank disables. */
  JUDGE_SCREEN_MODEL: z.string().default("gemini-3.5-flash-lite"),
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),
  /** Generation provider. Embeddings always use Gemini, so its key is needed either way. */
  LLM_PROVIDER: z
    .string()
    .optional()
    .transform((v) => v?.trim() || "gemini")
    .pipe(z.enum(["gemini", "anthropic"])),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  /** Empty disables the fallback. */
  ANTHROPIC_FALLBACK_MODEL: z.string().default("claude-opus-5"),
  ANTHROPIC_SCREEN_MODEL: z.string().default("claude-haiku-5-5"),
  /**
   * Judge prompt set. v3 (default): checklist output, per-judge trace views, cheap-then-strong
   * cascade. v2: free-text evidence and reason. v1: the original prompt (benchmark baseline).
   */
  JUDGE_PROMPT_VERSION: z
    .string()
    .optional()
    .transform((v) => v?.trim() || "v3")
    .pipe(z.enum(["v1", "v2", "v3"])),
};

export const ingestEnvSchema = z.object({
  ...shared,
  INGEST_PORT: z.coerce.number().int().default(4318),
  INGEST_MAX_BODY_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 1024 * 1024),
});

export const workerEnvSchema = z.object({
  ...shared,
  ...ai,
  TRACE_SETTLE_SECONDS: z.coerce.number().int().positive().default(30),
});

export const webEnvSchema = z.object({
  ...shared,
  BETTER_AUTH_SECRET: z.string().min(16),
  BETTER_AUTH_URL: z.string().url(),
  NEXT_PUBLIC_INGEST_URL: z.string().url().default("http://localhost:4318"),
});

export type IngestEnv = z.infer<typeof ingestEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;

/** Parses env vars against a schema and fails fast with a readable message. */
export function parseEnv<T extends z.ZodType>(schema: T, source = process.env): z.infer<T> {
  loadEnvFile();
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
