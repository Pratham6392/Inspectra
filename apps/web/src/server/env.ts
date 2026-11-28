import "server-only";
import { parseEnv, webEnvSchema, workerEnvSchema } from "@inspectra/config";

export const env = parseEnv(webEnvSchema);

/**
 * The AI settings the web app needs for span replay. Every key is optional with a default, so a
 * missing key never stops the dashboard: replay just shows why it is unavailable.
 */
const aiEnvSchema = workerEnvSchema.pick({
  LLM_PROVIDER: true,
  GOOGLE_GENERATIVE_AI_API_KEY: true,
  JUDGE_MODEL: true,
  JUDGE_FALLBACK_MODEL: true,
  EMBEDDING_MODEL: true,
  EMBEDDING_DIMENSIONS: true,
  ANTHROPIC_API_KEY: true,
  ANTHROPIC_MODEL: true,
  ANTHROPIC_FALLBACK_MODEL: true,
  JUDGE_SCREEN_MODEL: true,
  ANTHROPIC_SCREEN_MODEL: true,
});

export const aiEnv = parseEnv(aiEnvSchema);
