import {
  deriveTraceFacts,
  type ExpectedOutput,
  type GraderResult,
  type Judgement,
  type ProjectScope,
  type TraceDetail,
  type TraceFacts,
} from "@inspectra/core";
import type { Database } from "@inspectra/db";
import {
  addUsage,
  emptyUsage,
  type LlmClient,
  LlmError,
  type LlmTask,
  type LlmUsage,
  type ModelTier,
} from "@inspectra/llm";
import { estimateCost } from "@inspectra/otel";
import type { TraceStore } from "@inspectra/storage";
import { z } from "zod";
import { buildChecklistSchema, interpretChecklist } from "./checklist-judgement";
import { checklistFor } from "./checklists";
import { type CodeCheckConfig, codeCheckConfigSchema, runCodeChecks } from "./code-graders";
import { type GateMode, type GateReason, shouldRunJudge } from "./gate";
import type { CategoryConfig, OutputField } from "./output-fields";
import { buildJudgeSystemPrompt } from "./prompts/judge-system";
import { buildJudgeUserMessage } from "./prompts/judge-user";
import { buildJudgeV3Message, JUDGE_SYSTEM_PROMPT_V3 } from "./prompts/judge-v3";
import { buildV1JudgeUserMessage, V1_JUDGE_SYSTEM_PROMPT } from "./prompts/v1";
import { type RenderedTrace, renderTrace, TRACE_FORMAT_NOTE } from "./render";
import {
  type FindingInput,
  getJudge,
  getJudgeVersion,
  type JudgeRow,
  type JudgeVersionRow,
  parseStoredTriggers,
  type UpsertFindingResult,
  upsertFinding,
} from "./repository";
import { buildJudgementSchema, type RawJudgement } from "./schema";
import { validateJudgement } from "./validate-output";

/**
 * Which prompt set runJudge sends.
 * - v3 (default): checklist judging. Atomic yes/no checks, verdict computed in code, a narrow
 *   trace view per judge, a cacheable trace prefix, and a cheap-then-strong cascade.
 * - v2: free-text evidence, reason and verdict over the full trace.
 * - v1: the original prompt, kept as the benchmark baseline.
 * v1 and v2 stay selectable with JUDGE_PROMPT_VERSION as rollback switches.
 */
export const JUDGE_PROMPT_VERSIONS = ["v1", "v2", "v3"] as const;
export type JudgePromptVersion = (typeof JUDGE_PROMPT_VERSIONS)[number];
export const DEFAULT_JUDGE_PROMPT_VERSION: JudgePromptVersion = "v3";

/** The storage runJudge needs, as an interface so orchestration can be tested with fakes. */
export interface JudgeStore {
  getJudge(scope: ProjectScope, judgeId: string): Promise<JudgeRow | null>;
  getJudgeVersion(
    scope: ProjectScope,
    judgeId: string,
    version: number,
  ): Promise<JudgeVersionRow | null>;
  upsertFinding(scope: ProjectScope, input: FindingInput): Promise<UpsertFindingResult>;
}

/** The Postgres-backed JudgeStore. */
export function createJudgeStore(db: Database): JudgeStore {
  return {
    getJudge: (scope, judgeId) => getJudge(db, scope, judgeId),
    getJudgeVersion: (scope, judgeId, version) => getJudgeVersion(db, scope, judgeId, version),
    upsertFinding: (scope, input) => upsertFinding(db, scope, input),
  };
}

export interface RunJudgeDeps {
  judges: JudgeStore;
  traces: Pick<TraceStore, "getTrace" | "getTraceFacts">;
  llm: LlmClient;
  promptVersion?: JudgePromptVersion;
}

export interface RunJudgeOptions {
  /**
   * - `auto`: post-ingest; every gate filter applies, including sampling.
   * - `manual`: "Run on recent traces"; sampling is skipped.
   * - `eval`: scores an eval trace; returns the judgement and writes no finding.
   */
  mode: GateMode;
  /** Eval mode only: the expected answer, added to the prompt as a reference. */
  reference?: string | null;
  /** Pins a judge version (eval runs); defaults to the judge's current version. */
  judgeVersion?: number;
}

export type RunJudgeSkipReason =
  | Exclude<GateReason, "ok" | "eval_run">
  | "judge_not_found"
  | "version_not_found"
  | "trace_not_found"
  | "invalid_triggers";

interface RunOutcome {
  judgeVersion: number;
  /** The model that answered, or the last one tried on error. */
  model: string;
  /** Summed over every attempt, including a corrective retry and failed attempts. */
  usage: LlmUsage;
  /** The stored finding; null in eval mode, which writes nothing. */
  findingId: string | null;
  /** Production modes: the pattern the finding left because its verdict/version changed. */
  detachedFrom: string | null;
  /** Production modes: changes on every write of the finding; null in eval mode. */
  findingRevision: string | null;
}

export type RunJudgeResult =
  | { status: "skipped"; reason: RunJudgeSkipReason }
  | (RunOutcome & {
      status: "judged";
      judgement: Judgement;
      /** True when the finding still fails and should be (re)grouped into a pattern. */
      needsPatternAssign: boolean;
    })
  | (RunOutcome & { status: "error"; error: string });

/** The judge as it reads at the version being run: everything judging needs, no storage. */
export interface JudgeSpec {
  id: string;
  name: string;
  version: number;
  /** The built-in template the judge was created from; picks its checklist and trace view. */
  template: string | null;
  prompt: string;
  categories: CategoryConfig[];
  outputFields: OutputField[];
}

/** v1 output, kept byte-compatible with the original prompt so v1 can still be selected. */
const v1JudgementSchema = z.object({
  failed: z.boolean().describe("true if the agent run fails the criteria"),
  summary: z
    .string()
    .describe(
      "One short sentence naming the failure in general terms, e.g. 'Refunded the wrong order'. Empty if passed.",
    ),
  reason: z.string().describe("2-4 sentences explaining the verdict, citing specific steps."),
  severity: z
    .enum(["low", "medium", "high"])
    .describe("Impact on the user if failed; 'low' if passed."),
});

const fromV1 = (v1: z.infer<typeof v1JudgementSchema>): RawJudgement => ({
  evidence: [],
  reason: v1.reason,
  verdict: v1.failed ? "fail" : "pass",
  category: v1.failed ? "other" : "none",
  severity: v1.failed ? v1.severity : "none",
  summary: v1.summary,
});

/**
 * Evaluates one trace with one judge. Safe to retry: the finding id is deterministic.
 *
 * facts → gate → render → LLM → post-validate (at most one corrective retry) → store.
 * A non-terminal LLM failure is stored as a `verdict='error'` finding and returned, not
 * thrown, so a flaky provider doesn't burn job retries; terminal errors (bad key, bad
 * request) are thrown for the worker to turn into an UnrecoverableError.
 */
export async function runJudge(
  deps: RunJudgeDeps,
  scope: ProjectScope,
  traceId: string,
  judgeId: string,
  options: RunJudgeOptions,
): Promise<RunJudgeResult> {
  const { mode } = options;
  const row = await deps.judges.getJudge(scope, judgeId);
  if (!row) return { status: "skipped", reason: "judge_not_found" };

  const judge = await resolveJudge(deps.judges, scope, row, options.judgeVersion);
  if (!judge) return { status: "skipped", reason: "version_not_found" };

  // Eval runs ignore production triggers, so unreadable ones only matter elsewhere.
  const triggerConditions = mode === "eval" ? [] : parseStoredTriggers(row.triggerConditions);
  if (!triggerConditions) return { status: "skipped", reason: "invalid_triggers" };

  const facts = await deps.traces.getTraceFacts(scope, traceId);
  if (!facts) return { status: "skipped", reason: "trace_not_found" };

  const gate = shouldRunJudge({
    facts,
    judge: { id: row.id, enabled: row.enabled, sampleRate: row.sampleRate, triggerConditions },
    mode,
  });
  if (!gate.run) return { status: "skipped", reason: gate.reason as RunJudgeSkipReason };

  const trace = await deps.traces.getTrace(scope, traceId);
  if (!trace) return { status: "skipped", reason: "trace_not_found" };

  const call =
    row.kind === "code"
      ? gradeWithCode(row.codeConfig, trace, null)
      : await judgeTrace(deps.llm, trace, judge, {
          promptVersion: deps.promptVersion,
          mode: mode === "eval" ? "eval" : "production",
          reference: options.reference,
          facts,
        });
  const base = { judgeVersion: judge.version, model: call.model, usage: call.usage };

  if (mode === "eval")
    return "error" in call
      ? {
          status: "error",
          ...base,
          error: call.error,
          findingId: null,
          detachedFrom: null,
          findingRevision: null,
        }
      : {
          status: "judged",
          ...base,
          judgement: call.judgement,
          findingId: null,
          detachedFrom: null,
          findingRevision: null,
          needsPatternAssign: false,
        };

  const findingBase = {
    traceId,
    judgeId,
    judgeVersion: judge.version,
    model: call.model,
    usage: call.usage,
  };
  if ("error" in call) {
    const stored = await deps.judges.upsertFinding(scope, { ...findingBase, error: call.error });
    return {
      status: "error",
      ...base,
      error: call.error,
      findingId: stored.findingId,
      detachedFrom: stored.detachedFrom,
      findingRevision: stored.revision,
    };
  }
  const stored = await deps.judges.upsertFinding(scope, {
    ...findingBase,
    judgement: call.judgement,
  });
  return {
    status: "judged",
    ...base,
    judgement: call.judgement,
    findingId: stored.findingId,
    detachedFrom: stored.detachedFrom,
    findingRevision: stored.revision,
    needsPatternAssign: call.judgement.verdict === "fail",
  };
}

/** The model recorded on findings written by a code grader. */
export const CODE_GRADER_MODEL = "code";

/** Re-validated on read: a row written by older code must not crash grading. */
function parseStoredCodeConfig(value: unknown): CodeCheckConfig | null {
  const result = codeCheckConfigSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** Folds per-check results into one binary judgement: fails when any check fails. */
export function codeResultsToJudgement(results: readonly GraderResult[]): Judgement {
  const failedChecks = results.filter((r) => !r.passed);
  const failed = failedChecks.length > 0;
  return {
    verdict: failed ? "fail" : "pass",
    category: failed ? "other" : "none",
    severity: failed ? "medium" : "none",
    summary: failed ? `Failed: ${failedChecks.map((r) => r.name).join(", ")}`.slice(0, 300) : "",
    reason: (failed
      ? failedChecks.map((r) => `${r.name}: ${r.reason}`)
      : [`All ${results.length} checks passed.`]
    )
      .join("\n")
      .slice(0, 4_000),
    evidence: [],
    data: {},
  };
}

/** A code grader's run, shaped like an LLM outcome so both paths share the persistence code. */
function gradeWithCode(
  codeConfig: unknown,
  trace: TraceDetail,
  expected: ExpectedOutput,
): LlmOutcome & { results: GraderResult[] } {
  const base = { model: CODE_GRADER_MODEL, usage: emptyUsage() };
  const config = parseStoredCodeConfig(codeConfig);
  if (!config) return { ...base, error: "invalid code_config", results: [] };
  const results = runCodeChecks(trace, config.checks, expected);
  return { ...base, judgement: codeResultsToJudgement(results), results };
}

export interface JudgeForEvalInput {
  judgeId: string;
  traceId: string;
  /** The dataset item's expectation: the LLM's reference, or input to `expected_match`. */
  expectedOutput: ExpectedOutput;
  /** Pins an LLM judge's version; code graders always use their current checks. */
  judgeVersion?: number;
}

export type JudgeForEvalResult =
  | {
      status: "graded";
      result: GraderResult;
      /** Code graders: one result per check, for drill-down. LLM judges: empty. */
      checks: GraderResult[];
      model: string;
      usage: LlmUsage;
      costUsd: number;
    }
  | { status: "error"; error: string; model: string; usage: LlmUsage; costUsd: number };

/** How an expectation reads to an LLM judge as a reference answer. */
export function referenceText(expected: ExpectedOutput): string | null {
  if (expected === null) return null;
  if ("exact" in expected)
    return typeof expected.exact === "string" ? expected.exact : JSON.stringify(expected.exact);
  return JSON.stringify(expected);
}

/**
 * Grades one eval trial with one judge and writes NO finding: an LLM judge in eval mode with
 * the expected output as its reference, or a code grader's checks. A judge that cannot run
 * returns `error` (excluded from stats), never a grade.
 */
export async function judgeForEval(
  deps: RunJudgeDeps,
  scope: ProjectScope,
  input: JudgeForEvalInput,
): Promise<JudgeForEvalResult> {
  const none = { model: "", usage: emptyUsage(), costUsd: 0 };
  const row = await deps.judges.getJudge(scope, input.judgeId);
  if (!row) return { status: "error", error: "judge not found", ...none };

  if (row.kind === "code") {
    const trace = await deps.traces.getTrace(scope, input.traceId);
    if (!trace) return { status: "error", error: "trace not found", ...none };
    const outcome = gradeWithCode(row.codeConfig, trace, input.expectedOutput);
    const base = { model: outcome.model, usage: outcome.usage, costUsd: 0 };
    if ("error" in outcome) return { status: "error", error: outcome.error, ...base };
    return {
      status: "graded",
      result: {
        grader_id: row.id,
        grader_type: "code",
        name: row.name,
        passed: outcome.judgement.verdict === "pass",
        reason: outcome.judgement.reason,
      },
      checks: outcome.results,
      ...base,
    };
  }

  const run = await runJudge(deps, scope, input.traceId, input.judgeId, {
    mode: "eval",
    reference: referenceText(input.expectedOutput),
    judgeVersion: input.judgeVersion,
  });
  if (run.status === "skipped") return { status: "error", error: run.reason, ...none };
  const base = {
    model: run.model,
    usage: run.usage,
    costUsd: estimateCost(run.model, run.usage.inputTokens, run.usage.outputTokens) ?? 0,
  };
  if (run.status === "error") return { status: "error", error: run.error, ...base };
  return {
    status: "graded",
    result: {
      grader_id: row.id,
      grader_type: "llm",
      name: row.name,
      passed: run.judgement.verdict === "pass",
      reason: run.judgement.reason,
    },
    checks: [],
    ...base,
  };
}

async function resolveJudge(
  store: JudgeStore,
  scope: ProjectScope,
  row: JudgeRow,
  pinned: number | undefined,
): Promise<JudgeSpec | null> {
  const current: JudgeSpec = {
    id: row.id,
    name: row.name,
    version: row.version,
    template: row.template,
    prompt: row.prompt,
    categories: row.categories,
    outputFields: row.outputFields as OutputField[],
  };
  if (pinned === undefined || pinned === row.version) return current;
  const snapshot = await store.getJudgeVersion(scope, row.id, pinned);
  if (!snapshot) return null;
  return {
    ...current,
    version: snapshot.version,
    prompt: snapshot.prompt,
    categories: snapshot.categories,
    outputFields: snapshot.outputFields as OutputField[],
  };
}

type LlmOutcome = { model: string; usage: LlmUsage } & (
  | { judgement: Judgement }
  | { error: string }
);

export interface JudgeTraceOptions {
  promptVersion?: JudgePromptVersion;
  /** `eval` adds the reference answer (if any) and the eval addendum to the prompt. */
  mode: "production" | "eval";
  reference?: string | null;
  /** Precomputed facts (runJudge has them from storage); derived from the trace otherwise. */
  facts?: TraceFacts;
  /** The LLM task profile; the benchmark passes `bench` for its longer timeout. */
  task?: Extract<LlmTask, "judge" | "bench">;
}

/**
 * How a v3 verdict was reached:
 * - `direct`: one call to the primary model (no screen model configured, or it failed).
 * - `screen_pass`: the cheap model passed the run; the strong model was not called.
 * - `confirmed` / `overturned`: the cheap model failed the run and the strong model agreed / disagreed.
 * - `unconfirmed`: the cheap model failed the run and the strong model could not answer.
 * v1 and v2 always report `direct`.
 */
export type JudgeStage = "direct" | "screen_pass" | "confirmed" | "overturned" | "unconfirmed";

type JudgeTraceOutcomeBase = LlmOutcome & {
  /** What the model was shown, so callers can check evidence against it. */
  rendered: RenderedTrace;
  /** True when the first answer had problems and a corrective retry was sent. */
  corrected: boolean;
};

export type JudgeTraceOutcome = JudgeTraceOutcomeBase & { stage: JudgeStage };

interface JudgeRequest {
  system: string;
  prompt: string;
  schema: z.ZodType<RawJudgement> | typeof v1JudgementSchema;
  toRaw: (output: unknown) => RawJudgement;
  /** v1 has no evidence, so its output can't satisfy the checks a retry would fix. */
  correctable: boolean;
}

function buildRequest(
  version: Exclude<JudgePromptVersion, "v3">,
  judge: JudgeSpec,
  rendered: RenderedTrace,
  facts: TraceFacts,
  options: JudgeTraceOptions,
): JudgeRequest {
  if (version === "v1")
    return {
      system: V1_JUDGE_SYSTEM_PROMPT,
      prompt: buildV1JudgeUserMessage(judge.prompt, rendered.text),
      schema: v1JudgementSchema,
      toRaw: (o) => fromV1(o as z.infer<typeof v1JudgementSchema>),
      correctable: false,
    };
  return {
    system: buildJudgeSystemPrompt(TRACE_FORMAT_NOTE),
    prompt: buildJudgeUserMessage({
      renderedTrace: rendered.text,
      traceStats: traceStats(facts),
      judge,
      mode: options.mode,
      reference: options.reference,
    }),
    schema: buildJudgementSchema(judge),
    toRaw: (o) => o as RawJudgement,
    correctable: true,
  };
}

/**
 * Judges one trace with no storage: render → prompt → LLM → post-validate, with at most
 * one corrective retry. runJudge wraps it with gating and persistence; the benchmark
 * calls it directly so it measures exactly what production runs.
 */
export async function judgeTrace(
  llm: LlmClient,
  trace: TraceDetail,
  judge: JudgeSpec,
  options: JudgeTraceOptions,
): Promise<JudgeTraceOutcome> {
  const version = options.promptVersion ?? DEFAULT_JUDGE_PROMPT_VERSION;
  if (version === "v3") return judgeTraceV3(llm, trace, judge, options);
  return { ...(await judgeTraceV1V2(llm, trace, judge, options, version)), stage: "direct" };
}

/** One checklist answer: the call, then at most one corrective retry. */
interface ChecklistAttempt {
  model: string;
  usage: LlmUsage;
  judgement: Judgement;
  corrected: boolean;
}

/**
 * Prompt v3: the judge answers yes/no checks over the trace view it needs, and the verdict is
 * computed in code. With a screen model configured, every run is first graded by the cheap
 * model at low thinking; only a fail is re-checked by the strong model, whose answer wins.
 * Most runs pass, so most traffic stays on the cheap model.
 */
async function judgeTraceV3(
  llm: LlmClient,
  trace: TraceDetail,
  judge: JudgeSpec,
  options: JudgeTraceOptions,
): Promise<JudgeTraceOutcome> {
  const checklist = checklistFor(judge);
  const rendered = renderTrace(trace, { view: checklist.view });
  const facts = options.facts ?? deriveTraceFacts(trace, trace.spans);
  const message = buildJudgeV3Message({
    renderedTrace: rendered.text,
    traceStats: traceStats(facts),
    judge,
    checks: checklist.checks,
    // A template judge's checks already say what its criteria say; edited or custom ones don't.
    includeCriteria: checklist.checks.some((c) => c.category === "other"),
    mode: options.mode,
    reference: options.reference,
  });
  const schema = buildChecklistSchema(checklist.checks, judge.outputFields);

  const answer = async (
    tier: ModelTier,
    task: Extract<LlmTask, "judge_check" | "judge_confirm" | "bench">,
  ): Promise<ChecklistAttempt> => {
    const ask = (correction?: { previousOutput: unknown; problems: string[] }) =>
      llm.generateObject({
        system: JUDGE_SYSTEM_PROMPT_V3,
        cachePrefix: message.cachePrefix,
        prompt: message.prompt,
        schema,
        task,
        tier,
        correction,
      });
    const first = await ask();
    const checked = interpretChecklist(first.output, checklist.checks, rendered);
    if (checked.problems.length === 0)
      return {
        model: first.model,
        usage: first.usage,
        judgement: checked.judgement,
        corrected: false,
      };
    try {
      const second = await ask({ previousOutput: first.output, problems: checked.problems });
      return {
        model: second.model,
        usage: addUsage(first.usage, second.usage),
        judgement: interpretChecklist(second.output, checklist.checks, rendered).judgement,
        corrected: true,
      };
    } catch (err) {
      if (err instanceof LlmError && err.kind === "terminal") throw err;
      return {
        model: first.model,
        usage: addUsage(first.usage, err instanceof LlmError ? err.usage : undefined),
        judgement: checked.judgement,
        corrected: true,
      };
    }
  };
  // The bench keeps its own longer timeout for both stages.
  const checkTask = options.task === "bench" ? "bench" : "judge_check";
  const confirmTask = options.task === "bench" ? "bench" : "judge_confirm";
  const done = (a: ChecklistAttempt, stage: JudgeStage, usage = a.usage): JudgeTraceOutcome => ({
    model: a.model,
    usage,
    judgement: a.judgement,
    rendered,
    corrected: a.corrected,
    stage,
  });

  if (!llm.screenModelId) {
    try {
      return done(await answer("primary", checkTask), "direct");
    } catch (err) {
      return { ...toErrorOutcome(err, llm.modelId), rendered, corrected: false, stage: "direct" };
    }
  }

  let screen: ChecklistAttempt;
  try {
    screen = await answer("screen", checkTask);
  } catch (err) {
    // The cheap path is unavailable: grade directly with the strong model instead.
    const spent = err instanceof LlmError ? err.usage : undefined;
    try {
      const direct = await answer("primary", confirmTask);
      return done(direct, "direct", addUsage(direct.usage, spent));
    } catch (inner) {
      return { ...toErrorOutcome(inner, llm.modelId), rendered, corrected: false, stage: "direct" };
    }
  }
  if (screen.judgement.verdict === "pass") return done(screen, "screen_pass");

  try {
    const confirm = await answer("primary", confirmTask);
    return done(
      confirm,
      confirm.judgement.verdict === "fail" ? "confirmed" : "overturned",
      addUsage(screen.usage, confirm.usage),
    );
  } catch (err) {
    if (err instanceof LlmError && err.kind === "terminal") throw err;
    // The strong model couldn't answer; the screen's fail still stands, marked as unconfirmed.
    const spent = addUsage(screen.usage, err instanceof LlmError ? err.usage : undefined);
    return done(screen, "unconfirmed", spent);
  }
}

async function judgeTraceV1V2(
  llm: LlmClient,
  trace: TraceDetail,
  judge: JudgeSpec,
  options: JudgeTraceOptions,
  version: Exclude<JudgePromptVersion, "v3">,
): Promise<JudgeTraceOutcomeBase> {
  const rendered = renderTrace(trace);
  const facts = options.facts ?? deriveTraceFacts(trace, trace.spans);
  const request = buildRequest(version, judge, rendered, facts, options);
  const categoryIds = judge.categories.map((c) => c.id);
  const ask = (correction?: { previousOutput: unknown; problems: string[] }) =>
    llm.generateObject({
      system: request.system,
      prompt: request.prompt,
      schema: request.schema as z.ZodType,
      task: options.task ?? "judge",
      correction,
    });

  let first: Awaited<ReturnType<typeof ask>>;
  try {
    first = await ask();
  } catch (err) {
    return { ...toErrorOutcome(err, llm.modelId), rendered, corrected: false };
  }
  const checked = validateJudgement(request.toRaw(first.output), rendered, categoryIds);
  if (checked.problems.length === 0 || !request.correctable)
    return {
      model: first.model,
      usage: first.usage,
      judgement: checked.judgement,
      rendered,
      corrected: false,
    };

  try {
    const second = await ask({ previousOutput: first.output, problems: checked.problems });
    const rechecked = validateJudgement(request.toRaw(second.output), rendered, categoryIds);
    // Still imperfect after one retry: keep it with problems normalised away.
    return {
      model: second.model,
      usage: addUsage(first.usage, second.usage),
      judgement: rechecked.judgement,
      rendered,
      corrected: true,
    };
  } catch (err) {
    if (err instanceof LlmError && err.kind === "terminal") throw err;
    // The retry failed, but the first answer is still a usable (normalised) verdict.
    return {
      model: first.model,
      usage: addUsage(first.usage, err instanceof LlmError ? err.usage : undefined),
      judgement: checked.judgement,
      rendered,
      corrected: true,
    };
  }
}

/** Terminal and non-LLM errors propagate; anything retryable becomes an error outcome. */
function toErrorOutcome(err: unknown, fallbackModel: string): LlmOutcome {
  if (!(err instanceof LlmError) || err.kind === "terminal") throw err;
  return {
    model: err.model || fallbackModel,
    usage: err.usage,
    error: `${err.kind}/${err.reason}: ${err.message}`.slice(0, 2_000),
  };
}

const formatCost = (usd: number) => `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`;

/** Whole-run totals shown to the judge next to the trace. */
export function traceStats(facts: TraceFacts): Record<string, string | number> {
  return {
    status: facts.status.toUpperCase(),
    spans: facts.spanCount,
    errors: facts.errorCount,
    duration: `${(facts.durationMs / 1000).toFixed(1)}s`,
    tokens: facts.tokens,
    cost: formatCost(facts.cost),
    models: facts.models.join(", ") || "(none)",
    tools: facts.toolNames.join(", ") || "(none)",
  };
}
