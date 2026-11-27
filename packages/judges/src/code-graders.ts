import {
  type ExpectedOutput,
  type GraderResult,
  type Span,
  spanToolName,
  stableId,
  type TraceDetail,
} from "@inspectra/core";
import { z } from "zod";

/**
 * Deterministic graders: no LLM, no I/O. Each check reads the trace (and the dataset item's
 * expectation) and returns a binary verdict whose reason names the concrete value it checked,
 * so a failure is explainable without opening the trace.
 */

const MAX_PATTERN_LENGTH = 200;
/** Text longer than this is cut before matching, which bounds regex work on huge outputs. */
const MAX_MATCH_TEXT = 100_000;
const MAX_REASON_VALUE = 120;

/**
 * Rejects the classic catastrophic-backtracking shapes: a quantified group that itself holds a
 * quantifier (`(a+)+`, `(\w*)*`, `(a|b+){2,}`) and backreferences. Coarse on purpose: a false
 * reject only asks the author to simplify a pattern, a false accept can hang a worker.
 */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,?\d*\})/;
const BACKREFERENCE = /\\[1-9]|\\k</;

export function regexProblem(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) return `longer than ${MAX_PATTERN_LENGTH} characters`;
  if (NESTED_QUANTIFIER.test(pattern)) return "nested quantifiers can backtrack catastrophically";
  if (BACKREFERENCE.test(pattern)) return "backreferences are not allowed";
  try {
    new RegExp(pattern);
  } catch (err) {
    return `invalid regex: ${err instanceof Error ? err.message : String(err)}`;
  }
  return null;
}

const keyPath = z.string().min(1).max(200);

const validJsonCheck = z
  .object({
    type: z.literal("valid_json"),
    /** Top-level keys (dotted paths allowed) the parsed output must have. */
    required_keys: z.array(keyPath).max(50).optional(),
  })
  .strict();

const maxLatencyCheck = z
  .object({ type: z.literal("max_latency_ms"), threshold_ms: z.number().int().positive() })
  .strict();

const noErrorSpansCheck = z.object({ type: z.literal("no_error_spans") }).strict();

const requiredToolCheck = z
  .object({
    type: z.literal("required_tool"),
    tool_name: z.string().min(1).max(200),
    /** Every assertion must hold on the same call; one matching call passes. */
    args: z
      .array(
        z
          .object({
            key: keyPath,
            // JSON has no undefined, so a missing key is the only way to get one here.
            value: z.unknown().refine((v) => v !== undefined, { message: "value is required" }),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();

const textMatchCheck = z
  .object({
    type: z.literal("text_match"),
    mode: z.enum(["contains", "not_contains", "regex"]),
    pattern: z.string().min(1).max(MAX_PATTERN_LENGTH),
    case_sensitive: z.boolean().default(false),
  })
  .strict()
  .superRefine((check, ctx) => {
    if (check.mode !== "regex") return;
    const problem = regexProblem(check.pattern);
    if (problem) ctx.addIssue({ code: "custom", path: ["pattern"], message: problem });
  });

const expectedMatchCheck = z.object({ type: z.literal("expected_match") }).strict();

export const codeCheckSchema = z.discriminatedUnion("type", [
  validJsonCheck,
  maxLatencyCheck,
  noErrorSpansCheck,
  requiredToolCheck,
  textMatchCheck,
  expectedMatchCheck,
]);

/** A code grader's configuration: one or more checks, all of which must pass. */
export const codeCheckConfigSchema = z.object({ checks: z.array(codeCheckSchema).min(1).max(20) });

export type CodeCheck = z.infer<typeof codeCheckSchema>;
export type CodeCheckInput = z.input<typeof codeCheckSchema>;
export type CodeCheckConfig = z.infer<typeof codeCheckConfigSchema>;
export type CodeCheckType = CodeCheck["type"];

export function parseCodeCheckConfig(input: unknown): CodeCheckConfig {
  return codeCheckConfigSchema.parse(input);
}

/** Runs every check against one trace. Pure: same inputs, same results. */
export function runCodeChecks(
  trace: TraceDetail,
  checks: readonly CodeCheck[],
  expected: ExpectedOutput = null,
): GraderResult[] {
  const output = rootOutput(trace.spans);
  return checks.map((check) => {
    const { passed, reason } = evaluate(check, trace, output, expected);
    return {
      grader_id: codeGraderId(check),
      grader_type: "code",
      name: checkName(check),
      passed,
      reason,
    };
  });
}

/** Stable across runs and key order, so results for the same check line up over time. */
export function codeGraderId(check: CodeCheck): string {
  return stableId("cg", canonicalJson(check));
}

export function checkName(check: CodeCheck): string {
  switch (check.type) {
    case "max_latency_ms":
      return `max_latency_ms ≤ ${check.threshold_ms}`;
    case "required_tool":
      return `required_tool: ${check.tool_name}`;
    case "text_match":
      return `text_match ${check.mode}: ${clip(check.pattern, 40)}`;
    default:
      return check.type;
  }
}

/**
 * The run's final output: the root span's output, or else the output of the span that ended
 * last among those that recorded one (some SDKs leave the root's output empty).
 */
export function rootOutput(spans: readonly Span[]): string | null {
  const ids = new Set(spans.map((s) => s.spanId));
  const roots = spans
    .filter((s) => s.parentSpanId === null || !ids.has(s.parentSpanId))
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const rootValue = roots[0]?.output;
  if (rootValue) return rootValue;
  let last: Span | undefined;
  for (const span of spans) {
    if (!span.output) continue;
    if (!last || span.endTime.getTime() >= last.endTime.getTime()) last = span;
  }
  return last?.output ?? null;
}

interface Verdict {
  passed: boolean;
  reason: string;
}

const pass = (reason: string): Verdict => ({ passed: true, reason });
const fail = (reason: string): Verdict => ({ passed: false, reason });

function evaluate(
  check: CodeCheck,
  trace: TraceDetail,
  output: string | null,
  expected: ExpectedOutput,
): Verdict {
  switch (check.type) {
    case "valid_json":
      return checkValidJson(output, check.required_keys ?? []);
    case "max_latency_ms":
      return checkLatency(traceDurationMs(trace), check.threshold_ms);
    case "no_error_spans":
      return checkNoErrors(trace.spans);
    case "required_tool":
      return checkRequiredTool(trace.spans, check.tool_name, check.args ?? []);
    case "text_match":
      return checkText(output, check);
    case "expected_match":
      return checkExpected(trace, output, expected);
  }
}

function checkValidJson(output: string | null, requiredKeys: readonly string[]): Verdict {
  if (output === null) return fail("no final output was recorded");
  const parsed = parseJson(output);
  if (!parsed.ok) return fail(`final output is not valid JSON: ${quote(output)}`);
  const missing = requiredKeys.filter((key) => lookup(parsed.value, key) === undefined);
  if (missing.length > 0) return fail(`JSON output is missing keys: ${missing.join(", ")}`);
  return pass(
    requiredKeys.length > 0
      ? `JSON output has all required keys: ${requiredKeys.join(", ")}`
      : "final output is valid JSON",
  );
}

function checkLatency(durationMs: number, thresholdMs: number): Verdict {
  return durationMs <= thresholdMs
    ? pass(`run took ${durationMs} ms (limit ${thresholdMs} ms)`)
    : fail(`run took ${durationMs} ms, over the ${thresholdMs} ms limit`);
}

function checkNoErrors(spans: readonly Span[]): Verdict {
  const errors = spans.filter((s) => s.status === "error");
  if (errors.length === 0) return pass(`none of ${spans.length} spans errored`);
  const names = errors.slice(0, 3).map((s) => s.name);
  const more = errors.length > 3 ? ` and ${errors.length - 3} more` : "";
  return fail(`${errors.length} span(s) errored: ${names.join(", ")}${more}`);
}

function checkRequiredTool(
  spans: readonly Span[],
  toolName: string,
  args: readonly { key: string; value?: unknown }[],
): Verdict {
  const calls = spans.filter((s) => toolNameOf(s) === toolName);
  if (calls.length === 0) return fail(`tool "${toolName}" was never called`);
  if (args.length === 0) return pass(`tool "${toolName}" was called ${calls.length} time(s)`);

  const wanted = args.map((a) => `${a.key}=${JSON.stringify(a.value)}`).join(", ");
  const match = calls.some((span) => {
    const input = toolArguments(span.input);
    return args.every((a) => deepEqual(lookup(input, a.key), a.value));
  });
  if (match) return pass(`tool "${toolName}" was called with ${wanted}`);
  const seen = quote(calls[0]?.input ?? "(no input)");
  return fail(`tool "${toolName}" was never called with ${wanted}; first call input: ${seen}`);
}

function checkText(
  output: string | null,
  check: Extract<CodeCheck, { type: "text_match" }>,
): Verdict {
  if (output === null) return fail("no final output was recorded");
  const text = output.slice(0, MAX_MATCH_TEXT);
  const shown = quote(check.pattern);
  if (check.mode === "regex") {
    // The schema rejects unsafe patterns; this is a second line for configs stored before it did.
    const problem = regexProblem(check.pattern);
    if (problem) return fail(`regex ${shown} was not run: ${problem}`);
    const found = new RegExp(check.pattern, check.case_sensitive ? "" : "i").test(text);
    return found
      ? pass(`output matches regex ${shown}`)
      : fail(`output does not match regex ${shown}`);
  }
  const found = includes(text, check.pattern, check.case_sensitive);
  if (check.mode === "contains") {
    return found ? pass(`output contains ${shown}`) : fail(`output does not contain ${shown}`);
  }
  return found
    ? fail(`output contains forbidden ${shown}`)
    : pass(`output does not contain ${shown}`);
}

function checkExpected(
  trace: TraceDetail,
  output: string | null,
  expected: ExpectedOutput,
): Verdict {
  if (expected === null) return pass("no expectation");
  if ("exact" in expected) {
    if (output === null) return fail("no final output was recorded");
    const parsed = parseJson(output);
    const actual = parsed.ok ? parsed.value : output;
    return deepEqual(actual, expected.exact)
      ? pass("output equals the expected value exactly")
      : fail(
          `output ${quote(output)} differs from expected ${quote(JSON.stringify(expected.exact))}`,
        );
  }

  // Every field present must hold; the first failure is the reason.
  const passed: string[] = [];
  if (expected.required_tool !== undefined) {
    const v = checkRequiredTool(trace.spans, expected.required_tool, []);
    if (!v.passed) return v;
    passed.push(`called "${expected.required_tool}"`);
  }
  for (const needle of expected.must_contain ?? []) {
    if (output === null || !includes(output, needle, true))
      return fail(`output does not contain expected ${quote(needle)}`);
  }
  if (expected.must_contain?.length)
    passed.push(`contains ${expected.must_contain.length} expected string(s)`);
  for (const needle of expected.must_not_contain ?? []) {
    if (output !== null && includes(output, needle, true))
      return fail(`output contains forbidden ${quote(needle)}`);
  }
  if (expected.must_not_contain?.length) passed.push("contains no forbidden strings");
  if (expected.max_latency_ms !== undefined) {
    const v = checkLatency(traceDurationMs(trace), expected.max_latency_ms);
    if (!v.passed) return v;
    passed.push(v.reason);
  }
  return pass(passed.length > 0 ? `meets the expectation: ${passed.join("; ")}` : "no expectation");
}

// --- helpers -------------------------------------------------------------------------------

function traceDurationMs(trace: TraceDetail): number {
  return Math.max(0, trace.endTime.getTime() - trace.startTime.getTime());
}

function toolNameOf(span: Span): string | null {
  return spanToolName(span.attributes) ?? (span.kind === "tool" ? span.name : null);
}

/**
 * The arguments a tool call received. Instrumentors record either the arguments object itself
 * or a wrapper with an `arguments` field (object or JSON string); both read the same here.
 */
function toolArguments(input: string | null): unknown {
  if (input === null) return undefined;
  const parsed = parseJson(input);
  if (!parsed.ok) return undefined;
  const value = parsed.value;
  if (isRecord(value) && "arguments" in value) {
    const inner = value.arguments;
    if (typeof inner === "string") {
      const innerParsed = parseJson(inner);
      return innerParsed.ok ? innerParsed.value : inner;
    }
    if (isRecord(inner)) return inner;
  }
  return value;
}

type Parsed = { ok: true; value: unknown } | { ok: false };

function parseJson(text: string): Parsed {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads a dotted path; an exact key containing dots wins over the path reading. */
function lookup(value: unknown, path: string): unknown {
  if (isRecord(value) && Object.hasOwn(value, path)) return value[path];
  let current = value;
  for (const part of path.split(".")) {
    if (isRecord(current) && Object.hasOwn(current, part)) current = current[part];
    else if (Array.isArray(current) && /^\d+$/.test(part)) current = current[Number(part)];
    else return undefined;
  }
  return current;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function includes(text: string, needle: string, caseSensitive: boolean): boolean {
  return caseSensitive ? text.includes(needle) : text.toLowerCase().includes(needle.toLowerCase());
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const quote = (text: string) => JSON.stringify(clip(text, MAX_REASON_VALUE));
