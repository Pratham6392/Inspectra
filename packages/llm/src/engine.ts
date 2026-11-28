import type { ModelMessage, TextPart, UserContent } from "ai";

/** Provider options attached to one text part (e.g. `{ anthropic: { cacheControl } }`). */
export type TextPartProviderOptions = NonNullable<TextPart["providerOptions"]>;

import { classifyLlmError, LlmError } from "./errors";
import type { GenerateObjectResult, LlmCorrection, LlmUsage } from "./types";
import { addUsage, emptyUsage } from "./usage";

/** One provider call. Providers implement this; the engine owns all retry policy. */
export type Attempt<T> = (input: {
  modelId: string;
  messages: ModelMessage[];
  abortSignal: AbortSignal;
}) => Promise<{ output: T; modelId: string; usage: LlmUsage }>;

export interface RetryPolicy {
  /** Same-model retries for per-minute limits, 5xx and timeouts. */
  maxBackoffRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** A server asking us to wait longer than this is treated like a quota: switch model. */
  maxRetryAfterMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxBackoffRetries: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 20_000,
  maxRetryAfterMs: 30_000,
};

export interface RecoveryOptions<T> {
  /** Primary first, then fallbacks. */
  models: readonly string[];
  /** A single user turn. Exactly one of `prompt` and `messages` must be given. */
  prompt?: string;
  /** Sent before `prompt` in the same user turn, as its own part carrying `prefixOptions`. */
  promptPrefix?: string;
  /** Provider options on the prefix part, e.g. an Anthropic cache breakpoint. */
  prefixOptions?: TextPartProviderOptions;
  /** A ready-made conversation, used as-is. */
  messages?: readonly ModelMessage[];
  correction?: LlmCorrection;
  /** Allow one corrective retry on invalid output (structured calls). Defaults to true. */
  correctable?: boolean;
  timeoutMs: number;
  attempt: Attempt<T>;
  policy?: RetryPolicy;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs one structured-output call with the error taxonomy applied:
 * backoff on the same model, fall back to the next model, and at most ONE
 * corrective retry for invalid output. Usage is summed over every attempt.
 */
export async function generateWithRecovery<T>(
  opts: RecoveryOptions<T>,
): Promise<GenerateObjectResult<T>> {
  const policy = opts.policy ?? DEFAULT_RETRY_POLICY;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  if (opts.models.length === 0) throw new Error("generateWithRecovery needs at least one model");
  if ((opts.prompt === undefined) === (opts.messages === undefined)) {
    throw new Error("generateWithRecovery needs exactly one of prompt and messages");
  }

  let messages: ModelMessage[] =
    opts.messages !== undefined
      ? [...opts.messages]
      : initialMessages(opts.prompt ?? "", opts.correction, {
          text: opts.promptPrefix,
          providerOptions: opts.prefixOptions,
        });
  const correctable = opts.correctable ?? true;
  let usage = emptyUsage();
  let corrected = false;
  let lastError: LlmError | undefined;

  for (const modelId of opts.models) {
    let backoffRetries = 0;
    for (;;) {
      try {
        const result = await opts.attempt({
          modelId,
          messages,
          abortSignal: AbortSignal.timeout(opts.timeoutMs),
        });
        return {
          output: result.output,
          model: result.modelId,
          usage: addUsage(usage, result.usage),
        };
      } catch (err) {
        const c = classifyLlmError(err);
        usage = addUsage(usage, c.usage);
        lastError = new LlmError({ ...c, model: modelId, usage, cause: err });

        if (c.action === "correct" && correctable && !corrected) {
          corrected = true;
          messages = withCorrectiveTurns(messages, c.rawText, c.message);
          continue;
        }
        if (c.action === "backoff" && backoffRetries < policy.maxBackoffRetries) {
          if (c.retryAfterMs !== undefined && c.retryAfterMs > policy.maxRetryAfterMs) break;
          await sleep(backoffDelay(backoffRetries, c.retryAfterMs, policy, random));
          backoffRetries++;
          continue;
        }
        if (c.action === "fallback") break;
        throw lastError;
      }
    }
  }
  // Every model was skipped (overloaded, retired, out of quota). The last kind decides
  // whether a later job retry can help.
  throw lastError ?? new Error("unreachable: no attempt was made");
}

/** Exponential backoff with jitter, or the server's own hint when it gave one. */
export function backoffDelay(
  retry: number,
  retryAfterMs: number | undefined,
  policy: RetryPolicy,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined) return Math.min(retryAfterMs, policy.maxRetryAfterMs);
  const exponential = Math.min(policy.baseDelayMs * 2 ** retry, policy.maxDelayMs);
  return Math.round(exponential * (0.5 + random() / 2));
}

/**
 * The prompt, plus the caller's correction turn when it is re-asking about an earlier answer.
 * With a prefix, the user turn is two text parts so the prefix can carry a cache marker; the
 * corrective turns go after it, so a retry still reuses the cached prefix.
 */
export function initialMessages(
  prompt: string,
  correction?: LlmCorrection,
  prefix?: { text?: string; providerOptions?: TextPartProviderOptions },
): ModelMessage[] {
  const content: UserContent = prefix?.text
    ? [
        {
          type: "text",
          text: prefix.text,
          ...(prefix.providerOptions && { providerOptions: prefix.providerOptions }),
        },
        { type: "text", text: prompt },
      ]
    : prompt;
  const messages: ModelMessage[] = [{ role: "user", content }];
  if (!correction) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(correction.previousOutput) },
    { role: "user", content: correctionPrompt(correction.problems) },
  ];
}

export function correctionPrompt(problems: readonly string[]): string {
  const list = problems.map((p) => `- ${p}`).join("\n");
  return `Your previous answer broke these rules:\n${list}\n\nFix these problems and answer again. Keep everything that was correct.`;
}

const MAX_REPLAYED_CHARS = 8_000;

/**
 * Turns that quote an unusable answer back to the model. Without any text to
 * quote, the follow-up is folded into the last user turn rather than inventing
 * an assistant message.
 */
export function withCorrectiveTurns(
  messages: readonly ModelMessage[],
  rawText: string | undefined,
  problem: string,
): ModelMessage[] {
  const followUp = `Your previous reply could not be used: ${problem}\n\nReply again with only a JSON object that matches the required schema.`;
  if (rawText?.trim()) {
    return [
      ...messages,
      { role: "assistant", content: rawText.slice(0, MAX_REPLAYED_CHARS) },
      { role: "user", content: followUp },
    ];
  }
  const last = messages.at(-1);
  if (last?.role === "user" && typeof last.content === "string") {
    return [...messages.slice(0, -1), { role: "user", content: `${last.content}\n\n${followUp}` }];
  }
  return [...messages, { role: "user", content: followUp }];
}
