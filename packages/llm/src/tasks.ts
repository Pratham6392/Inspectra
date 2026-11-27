import type { LlmTask } from "./types";

export type ThinkingLevel = "low" | "medium";

export interface TaskSettings {
  /** Per-attempt deadline. A hung provider call must not hold a queue slot forever. */
  timeoutMs: number;
  /**
   * Judging reads a whole trace and benefits from reasoning; grouping and
   * validation are short yes/no style decisions where extra thinking only adds
   * latency and cost.
   */
  thinking: ThinkingLevel;
  /** Generous for small JSON answers, but keeps non-streaming requests bounded. */
  maxOutputTokens: number;
}

export const TASK_SETTINGS: Record<LlmTask, TaskSettings> = {
  judge: { timeoutMs: 90_000, thinking: "medium", maxOutputTokens: 16_000 },
  group: { timeoutMs: 45_000, thinking: "low", maxOutputTokens: 16_000 },
  validate: { timeoutMs: 45_000, thinking: "low", maxOutputTokens: 16_000 },
  // Bench replays judge prompts offline, so it mirrors the judge's reasoning
  // level and tolerates slower responses.
  bench: { timeoutMs: 120_000, thinking: "medium", maxOutputTokens: 16_000 },
  // Replay re-runs a customer's recorded prompt; answers can be long prose, not small JSON.
  replay: { timeoutMs: 120_000, thinking: "low", maxOutputTokens: 16_000 },
};
