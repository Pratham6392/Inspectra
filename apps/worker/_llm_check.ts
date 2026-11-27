import { parseEnv, workerEnvSchema } from "@inspectra/config";
import { createGeminiClient } from "@inspectra/llm";
import { z } from "../../packages/llm/node_modules/zod/index.js";

const env = parseEnv(workerEnvSchema);
for (const model of [
  "gemini-3.8-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.7-flash",
]) {
  const llm = createGeminiClient({
    apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
    judgeModel: model,
    embeddingModel: env.EMBEDDING_MODEL,
    embeddingDimensions: env.EMBEDDING_DIMENSIONS,
  });
  const t0 = Date.now();
  try {
    const out = await llm.generateObject({
      system: "Answer strictly.",
      prompt: "Is 17 a prime number?",
      schema: z.object({ answer: z.boolean(), reason: z.string() }),
    });
    console.log(`OK     ${model.padEnd(24)} ${Date.now() - t0}ms answer=${out.answer}`);
  } catch (e) {
    console.log(
      `FAILED ${model.padEnd(24)} ${(e as Error).message.replace(/\s+/g, " ").slice(0, 140)}`,
    );
  }
}
