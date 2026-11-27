import type { z } from "zod";

export type LlmProvider = "gemini" | "anthropic";

/**
 * Why a call is made. The task picks the per-attempt timeout and the thinking
 * level, so callers state intent instead of tuning provider knobs.
 */
export type LlmTask = "judge" | "group" | "validate" | "bench" | "replay";

/** Token counts summed over every attempt of one call (failed attempts are billed too). */
export interface LlmUsage {
  inputTokens: number;
  /** Includes `reasoningTokens`. */
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
}

/**
 * A caller-detected problem with an earlier answer (e.g. evidence that is not in
 * the trace). Passing it sends the earlier answer back as the assistant turn and
 * a follow-up user turn quoting the problems, so the model fixes its own answer
 * instead of starting over.
 */
export interface LlmCorrection {
  previousOutput: unknown;
  problems: string[];
}

export interface GenerateObjectArgs<S extends z.ZodType> {
  system: string;
  prompt: string;
  schema: S;
  task: LlmTask;
  correction?: LlmCorrection;
}

export interface GenerateObjectResult<T> {
  output: T;
  /** The model that actually answered (may be the fallback). */
  model: string;
  usage: LlmUsage;
}

/**
 * The only AI capabilities the platform needs. Feature packages depend on this
 * interface; provider SDKs are used only inside this package.
 */
export interface LlmClient {
  readonly provider: LlmProvider;
  /** The primary generation model. Results report the model that actually answered. */
  readonly modelId: string;
  generateObject<S extends z.ZodType>(
    args: GenerateObjectArgs<S>,
  ): Promise<GenerateObjectResult<z.infer<S>>>;
  embed(text: string): Promise<number[]>;
}

/** One turn of a plain-text conversation (system text is passed separately). */
export interface LlmTextMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateTextArgs {
  system?: string;
  messages: LlmTextMessage[];
  task: Extract<LlmTask, "replay">;
  /** One of `listModels()`; omitted means the primary model with its fallbacks. */
  model?: string;
}

export interface GenerateTextResult {
  text: string;
  /** The model that actually answered (may be the fallback). */
  model: string;
  usage: LlmUsage;
}

/**
 * Plain-text generation, for replaying recorded LLM calls. Kept apart from `LlmClient` so
 * clients that only judge and group (and their test fakes) need not implement it.
 */
export interface TextLlmClient {
  /** The generation models this client may call, primary first. */
  listModels(): readonly string[];
  generateText(args: GenerateTextArgs): Promise<GenerateTextResult>;
}

/** What the provider factories build: structured output, embeddings and plain text. */
export type FullLlmClient = LlmClient & TextLlmClient;
