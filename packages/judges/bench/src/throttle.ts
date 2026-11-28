import type { GenerateObjectArgs, LlmClient } from "@inspectra/llm";
import type { z } from "zod";

/**
 * Wraps an LlmClient so request *starts* are spaced to at most `rpm` per minute. Applied at
 * the client, not per case, because one case can make two requests (corrective retry).
 */
export function throttleLlm(llm: LlmClient, rpm: number): LlmClient {
  const gapMs = 60_000 / rpm;
  let nextSlot = 0;
  const waitTurn = async () => {
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + gapMs;
    if (at > now) await sleep(at - now);
  };
  return {
    provider: llm.provider,
    modelId: llm.modelId,
    screenModelId: llm.screenModelId,
    async generateObject<S extends z.ZodType>(args: GenerateObjectArgs<S>) {
      await waitTurn();
      return llm.generateObject(args);
    },
    embed: (text) => llm.embed(text),
  };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Exponential backoff with jitter for a 0-based retry number. */
export const backoffMs = (retry: number) => 2_000 * 2 ** retry + Math.random() * 1_000;
