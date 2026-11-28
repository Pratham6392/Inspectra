import { ProviderError } from "@inspectra/core";
import {
  APICallError,
  InvalidArgumentError,
  InvalidPromptError,
  JSONParseError,
  LoadAPIKeyError,
  NoObjectGeneratedError,
  RetryError,
  TypeValidationError,
} from "ai";
import type { LlmUsage } from "./types";
import { emptyUsage, toLlmUsage } from "./usage";

/**
 * What a caller should do with a failed call:
 * - `transient`: try again later (BullMQ retry with backoff);
 * - `invalid_output`: the model could not produce schema-valid output, even after a corrective retry;
 * - `terminal`: retrying cannot help (bad request, bad key, model gone) — fail the job for good.
 */
export type LlmErrorKind = "transient" | "invalid_output" | "terminal";

/** Finer-grained cause, for logs and stored error text. */
export type LlmErrorReason =
  | "rate_limited"
  | "quota_exhausted"
  | "overloaded"
  | "model_unavailable"
  | "server_error"
  | "timeout"
  | "network"
  | "invalid_output"
  | "bad_request"
  | "auth"
  | "unknown";

export class LlmError extends ProviderError {
  readonly kind: LlmErrorKind;
  readonly reason: LlmErrorReason;
  /** The last model that was tried. */
  readonly model: string;
  /** Tokens spent across all attempts, so even a failed call can be costed. */
  readonly usage: LlmUsage;

  constructor(args: {
    message: string;
    kind: LlmErrorKind;
    reason: LlmErrorReason;
    model: string;
    usage?: LlmUsage;
    cause?: unknown;
  }) {
    super(args.message);
    this.kind = args.kind;
    this.reason = args.reason;
    this.model = args.model;
    this.usage = args.usage ?? emptyUsage();
    this.cause = args.cause;
  }
}

/**
 * What the client does about one failed attempt before giving up:
 * - `backoff`: wait and retry the same model (per-minute limits, 5xx, timeouts);
 * - `fallback`: move to the next model (overload, retired model, daily quota);
 * - `correct`: one retry with a follow-up turn quoting the problem;
 * - `raise`: stop now.
 */
export type RecoveryAction = "backoff" | "fallback" | "correct" | "raise";

export interface ErrorClassification {
  kind: LlmErrorKind;
  reason: LlmErrorReason;
  action: RecoveryAction;
  message: string;
  /** Server-suggested wait, when it told us one. */
  retryAfterMs?: number;
  /** The unusable text the model produced, quoted back in the corrective turn. */
  rawText?: string;
  /** Tokens billed for the failed attempt, when the SDK reports them. */
  usage?: LlmUsage;
}

const OVERLOADED = /overloaded|high demand|unavailable|capacity/i;
const RETIRED = /no longer available|deprecated|retired|not found|is not supported for/i;
/** Gemini names daily quotas `...PerDay...`; a per-minute 429 clears quickly, a daily one won't. */
const DAILY_QUOTA = /per.?day|daily/i;

/** Pure: maps any error thrown by an AI SDK call onto our taxonomy. */
export function classifyLlmError(err: unknown): ErrorClassification {
  // `maxRetries: 0` means the SDK should not wrap errors, but unwrap defensively.
  if (RetryError.isInstance(err)) return classifyLlmError(err.lastError);

  if (err instanceof LlmError) {
    return { kind: err.kind, reason: err.reason, action: "raise", message: err.message };
  }

  if (NoObjectGeneratedError.isInstance(err)) {
    return {
      kind: "invalid_output",
      reason: "invalid_output",
      action: "correct",
      message: describeOutputProblem(err),
      rawText: err.text,
      usage: toLlmUsage(err.usage),
    };
  }
  if (TypeValidationError.isInstance(err) || JSONParseError.isInstance(err)) {
    return {
      kind: "invalid_output",
      reason: "invalid_output",
      action: "correct",
      message: err.message,
    };
  }

  // Our request was malformed before it left the process: retrying cannot help, so fail loudly.
  if (InvalidPromptError.isInstance(err) || InvalidArgumentError.isInstance(err)) {
    return { kind: "terminal", reason: "bad_request", action: "raise", message: err.message };
  }

  if (LoadAPIKeyError.isInstance(err)) {
    return { kind: "terminal", reason: "auth", action: "raise", message: err.message };
  }

  if (APICallError.isInstance(err)) return classifyApiCallError(err);

  if (isTimeout(err)) {
    return {
      kind: "transient",
      reason: "timeout",
      action: "backoff",
      message: "LLM call timed out",
    };
  }

  return {
    kind: "transient",
    reason: "unknown",
    action: "raise",
    message: err instanceof Error ? err.message : String(err),
  };
}

function classifyApiCallError(err: APICallError): ErrorClassification {
  const status = err.statusCode;
  const text = `${err.message} ${err.responseBody ?? ""}`;
  const message = status ? `${status}: ${err.message}` : err.message;

  if (status === undefined) {
    return { kind: "transient", reason: "network", action: "backoff", message };
  }
  if (status === 401 || status === 403) {
    return { kind: "terminal", reason: "auth", action: "raise", message };
  }
  if (status === 429) {
    if (DAILY_QUOTA.test(text)) {
      return { kind: "transient", reason: "quota_exhausted", action: "fallback", message };
    }
    return {
      kind: "transient",
      reason: "rate_limited",
      action: "backoff",
      message,
      retryAfterMs: parseRetryAfterMs(err.responseHeaders, err.responseBody),
    };
  }
  // 529 is Anthropic's "overloaded"; Gemini uses 503 with a "high demand" message.
  if (status === 503 || status === 529 || (status >= 500 && OVERLOADED.test(text))) {
    return { kind: "transient", reason: "overloaded", action: "fallback", message };
  }
  if (status === 404 || (status >= 400 && status < 500 && RETIRED.test(err.message))) {
    // Terminal if no fallback is left: retrying a model that does not exist won't help.
    return { kind: "terminal", reason: "model_unavailable", action: "fallback", message };
  }
  if (status === 408 || status === 409) {
    return { kind: "transient", reason: "timeout", action: "backoff", message };
  }
  if (status >= 500) {
    return { kind: "transient", reason: "server_error", action: "backoff", message };
  }
  return { kind: "terminal", reason: "bad_request", action: "raise", message };
}

function isTimeout(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  return err.cause instanceof Error && isTimeout(err.cause);
}

const MAX_PROBLEM_CHARS = 1_000;

function describeOutputProblem(err: NoObjectGeneratedError): string {
  const cause = err.cause instanceof Error ? err.cause.message : "";
  const finish = err.finishReason ? ` (finish reason: ${err.finishReason})` : "";
  return `${cause || err.message}${finish}`.slice(0, MAX_PROBLEM_CHARS);
}

/**
 * Reads the server's suggested wait from `retry-after-ms`, `retry-after`
 * (seconds or HTTP date) or Gemini's `"retryDelay": "31s"` body field.
 */
export function parseRetryAfterMs(
  headers: Record<string, string> | undefined,
  body: string | undefined,
  now: number = Date.now(),
): number | undefined {
  const header = (name: string) =>
    headers?.[name] ?? Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];

  const ms = Number(header("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;

  const retryAfter = header("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }

  const delay = body?.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (delay?.[1]) return Number(delay[1]) * 1000;
  return undefined;
}
