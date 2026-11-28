import type { ProjectScope, TraceDetail } from "@inspectra/core";
import {
  type GenerateObjectArgs,
  type GenerateObjectResult,
  type LlmClient,
  LlmError,
  type LlmUsage,
} from "@inspectra/llm";
import { beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { V1_JUDGE_SYSTEM_PROMPT } from "./prompts/v1";
import type { FindingInput, JudgeRow, JudgeVersionRow, UpsertFindingResult } from "./repository";
import { CODE_GRADER_MODEL, type JudgeStore, judgeForEval, runJudge } from "./run-judge";
import type { RawJudgement } from "./schema";
import { makeSpan, makeTrace } from "./test-helpers";

const scope: ProjectScope = { workspaceId: "ws_1", projectId: "prj_1" };
const usage = (n: number): LlmUsage => ({
  inputTokens: n,
  outputTokens: n,
  reasoningTokens: 0,
  cachedInputTokens: 0,
});

const CANCEL_CLAIM = "Your subscription has been cancelled";

function sampleTrace(over: Partial<TraceDetail> = {}): TraceDetail {
  return makeTrace(
    [
      makeSpan({
        spanId: "root",
        kind: "agent",
        input: "Cancel my subscription",
        output: CANCEL_CLAIM,
      }),
      makeSpan({
        spanId: "tool",
        parentSpanId: "root",
        name: "cancel_subscription",
        kind: "tool",
        status: "error",
        statusMessage: "Subscription not found",
      }),
    ],
    { status: "error", ...over },
  );
}

function judgeRow(over: Partial<JudgeRow> = {}): JudgeRow {
  return {
    id: "jdg_1",
    projectId: scope.projectId,
    name: "Task completion",
    prompt: "Fail if the agent claims an action that did not happen.",
    sampleRate: 100,
    enabled: true,
    version: 2,
    template: "task-completion",
    categories: [{ id: "claimed_not_done", what: "Claims success it did not get.", notFor: "" }],
    outputFields: [],
    triggerConditions: [],
    kind: "llm",
    codeConfig: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}

const failOutput = (quote = CANCEL_CLAIM): RawJudgement => ({
  evidence: [{ span: 1, quote }],
  reason: "The tool failed but the answer claims success.",
  verdict: "fail",
  category: "claimed_not_done",
  severity: "high",
  summary: "Claimed a cancellation that failed",
});

type Reply = { output: unknown } | { error: unknown };

/** An LlmClient that replays scripted replies and records every request. */
class FakeLlm implements LlmClient {
  readonly provider = "gemini" as const;
  readonly modelId = "gemini-test";
  readonly screenModelId = null;
  readonly calls: GenerateObjectArgs<z.ZodType>[] = [];
  constructor(private readonly replies: Reply[]) {}

  async generateObject<S extends z.ZodType>(
    args: GenerateObjectArgs<S>,
  ): Promise<GenerateObjectResult<z.infer<S>>> {
    this.calls.push(args);
    const reply = this.replies.shift();
    if (!reply) throw new Error("unexpected LLM call");
    if ("error" in reply) throw reply.error;
    return { output: reply.output as z.infer<S>, model: "gemini-answered", usage: usage(10) };
  }

  async embed(): Promise<number[]> {
    return [];
  }
}

class FakeJudgeStore implements JudgeStore {
  readonly findings: FindingInput[] = [];
  readonly versions = new Map<number, JudgeVersionRow>();
  constructor(public judge: JudgeRow | null) {}

  async getJudge() {
    return this.judge;
  }
  async getJudgeVersion(_scope: ProjectScope, _judgeId: string, version: number) {
    return this.versions.get(version) ?? null;
  }
  async upsertFinding(_scope: ProjectScope, input: FindingInput): Promise<UpsertFindingResult> {
    this.findings.push(input);
    return {
      findingId: "fnd_1",
      verdict: "judgement" in input ? input.judgement.verdict : "error",
      written: true,
      detachedFrom: null,
      revision: `r${this.findings.length}`,
    };
  }
}

function fakeTraces(trace: TraceDetail | null, evalRunId: string | null = null) {
  return {
    getTrace: async () => trace,
    getTraceFacts: async () =>
      trace && {
        traceId: trace.traceId,
        name: trace.name,
        environment: "production",
        status: trace.status,
        tags: [],
        models: [],
        toolNames: ["cancel_subscription"],
        userId: null,
        sessionId: null,
        spanCount: trace.spans.length,
        errorCount: 1,
        cost: 0,
        tokens: 0,
        durationMs: 2500,
        metadata: {},
        evalRunId,
      },
  };
}

describe("runJudge", () => {
  let store: FakeJudgeStore;
  beforeEach(() => {
    store = new FakeJudgeStore(judgeRow());
  });

  describe("gate", () => {
    it("skips a disabled judge without calling the model", async () => {
      store.judge = judgeRow({ enabled: false });
      const llm = new FakeLlm([]);
      const result = await runJudge(
        { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "auto" },
      );
      expect(result).toEqual({ status: "skipped", reason: "disabled" });
      expect(llm.calls).toHaveLength(0);
      expect(store.findings).toHaveLength(0);
    });

    it("skips eval traces in production modes", async () => {
      const llm = new FakeLlm([]);
      const result = await runJudge(
        { judges: store, traces: fakeTraces(sampleTrace(), "run_1"), llm, promptVersion: "v2" },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "manual" },
      );
      expect(result).toEqual({ status: "skipped", reason: "eval_trace" });
      expect(llm.calls).toHaveLength(0);
    });

    it("skips traces that don't match the judge's triggers", async () => {
      store.judge = judgeRow({
        triggerConditions: [{ field: "environment", op: "eq", value: "staging" }],
      });
      const llm = new FakeLlm([]);
      const result = await runJudge(
        { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "auto" },
      );
      expect(result).toEqual({ status: "skipped", reason: "trigger_mismatch" });
    });

    it("skips sampled-out traces on the auto path but not on manual runs", async () => {
      store.judge = judgeRow({ sampleRate: 0 });
      const auto = await runJudge(
        {
          judges: store,
          traces: fakeTraces(sampleTrace()),
          llm: new FakeLlm([]),
          promptVersion: "v2",
        },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "auto" },
      );
      expect(auto).toEqual({ status: "skipped", reason: "sampled_out" });

      const manual = await runJudge(
        {
          judges: store,
          traces: fakeTraces(sampleTrace()),
          llm: new FakeLlm([{ output: failOutput() }]),
        },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "manual" },
      );
      expect(manual.status).toBe("judged");
    });

    it("skips an unknown trace", async () => {
      const result = await runJudge(
        { judges: store, traces: fakeTraces(null), llm: new FakeLlm([]), promptVersion: "v2" },
        scope,
        "missing",
        "jdg_1",
        { mode: "auto" },
      );
      expect(result).toEqual({ status: "skipped", reason: "trace_not_found" });
    });
  });

  it("judges with the v2 prompt and stores a fail with linked evidence", async () => {
    const llm = new FakeLlm([{ output: failOutput() }]);
    const result = await runJudge(
      { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "auto" },
    );

    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0];
    expect(call?.task).toBe("judge");
    expect(call?.system).toContain("TRACE FORMAT");
    expect(call?.prompt).toMatch(/^<trace id=/);
    expect(call?.prompt).toContain("claimed_not_done");

    expect(result.status).toBe("judged");
    if (result.status !== "judged") return;
    expect(result.needsPatternAssign).toBe(true);
    expect(result.judgeVersion).toBe(2);
    expect(result.model).toBe("gemini-answered");
    // Passed through from the store so the worker can key the pattern-assign job on it.
    expect(result.findingRevision).toBe("r1");

    const stored = store.findings[0];
    expect(stored && "judgement" in stored).toBe(true);
    if (!stored || !("judgement" in stored)) return;
    expect(stored.judgeVersion).toBe(2);
    expect(stored.model).toBe("gemini-answered");
    expect(stored.usage).toMatchObject({ inputTokens: 10, outputTokens: 10 });
    expect(stored.judgement.evidence).toEqual([
      { spanId: "root", n: 1, quote: CANCEL_CLAIM, verified: true },
    ]);
  });

  it("spends one corrective retry on output that fails the post-checks", async () => {
    const llm = new FakeLlm([
      { output: failOutput("The agent refunded the order") },
      { output: failOutput() },
    ]);
    const result = await runJudge(
      { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "auto" },
    );

    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]?.correction?.problems.join(" ")).toContain("does not appear in span [1]");
    expect(llm.calls[1]?.correction?.previousOutput).toEqual(
      failOutput("The agent refunded the order"),
    );
    if (result.status !== "judged") throw new Error(`expected judged, got ${result.status}`);
    expect(result.usage.inputTokens).toBe(20);
    expect(result.judgement.evidence[0]?.verified).toBe(true);
  });

  it("stores a still-invalid retry normalised instead of retrying again", async () => {
    const bad = failOutput("not in the trace");
    const llm = new FakeLlm([{ output: bad }, { output: { ...bad, category: "made_up" } }]);
    const result = await runJudge(
      { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "auto" },
    );
    expect(llm.calls).toHaveLength(2);
    if (result.status !== "judged") throw new Error(`expected judged, got ${result.status}`);
    expect(result.judgement.category).toBe("other");
    expect(result.judgement.evidence[0]?.verified).toBe(false);
  });

  it("stores a verdict='error' finding with usage when the model keeps failing", async () => {
    const llm = new FakeLlm([
      {
        error: new LlmError({
          message: "rate limited",
          kind: "transient",
          reason: "rate_limited",
          model: "gemini-fallback",
          usage: usage(7),
        }),
      },
    ]);
    const result = await runJudge(
      { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "auto" },
    );
    expect(result.status).toBe("error");
    const stored = store.findings[0];
    expect(stored && "error" in stored && stored.error).toContain("rate_limited");
    expect(stored?.model).toBe("gemini-fallback");
    expect(stored?.usage.inputTokens).toBe(7);
  });

  it("throws terminal errors so the worker can stop retrying", async () => {
    const terminal = new LlmError({
      message: "bad key",
      kind: "terminal",
      reason: "auth",
      model: "gemini-test",
    });
    await expect(
      runJudge(
        {
          judges: store,
          traces: fakeTraces(sampleTrace()),
          llm: new FakeLlm([{ error: terminal }]),
        },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "auto" },
      ),
    ).rejects.toBe(terminal);
    expect(store.findings).toHaveLength(0);
  });

  it("in eval mode, judges a pinned version with the reference and writes nothing", async () => {
    store.judge = judgeRow({ enabled: false, sampleRate: 0 });
    store.versions.set(1, {
      judgeId: "jdg_1",
      version: 1,
      projectId: scope.projectId,
      prompt: "PINNED CRITERIA v1",
      categories: [],
      outputFields: [],
      createdAt: new Date(0),
    });
    const llm = new FakeLlm([{ output: { ...failOutput(), category: "other" } }]);
    const result = await runJudge(
      { judges: store, traces: fakeTraces(sampleTrace(), "run_1"), llm, promptVersion: "v2" },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "eval", judgeVersion: 1, reference: "The subscription could not be found." },
    );

    expect(result.status).toBe("judged");
    if (result.status !== "judged") return;
    expect(result.findingId).toBeNull();
    expect(result.findingRevision).toBeNull();
    expect(result.judgeVersion).toBe(1);
    expect(store.findings).toHaveLength(0);
    expect(llm.calls[0]?.prompt).toContain("PINNED CRITERIA v1");
    expect(llm.calls[0]?.prompt).toContain("The subscription could not be found.");
  });

  describe("code graders", () => {
    const codeJudge = () =>
      judgeRow({
        kind: "code",
        codeConfig: { checks: [{ type: "no_error_spans" }] },
      });

    it("grades without an LLM, stores the finding and queues grouping on failure", async () => {
      store.judge = codeJudge();
      const llm = new FakeLlm([]);
      const result = await runJudge(
        { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v2" },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "manual" },
      );
      expect(llm.calls).toHaveLength(0);
      expect(result.status).toBe("judged");
      if (result.status !== "judged") return;
      expect(result.judgement.verdict).toBe("fail");
      expect(result.needsPatternAssign).toBe(true);
      expect(result.model).toBe(CODE_GRADER_MODEL);
      expect(store.findings).toHaveLength(1);
    });

    it("stores an error finding when the stored config is unreadable", async () => {
      store.judge = judgeRow({ kind: "code", codeConfig: { checks: [] } });
      const result = await runJudge(
        {
          judges: store,
          traces: fakeTraces(sampleTrace()),
          llm: new FakeLlm([]),
          promptVersion: "v2",
        },
        scope,
        "trace-1",
        "jdg_1",
        { mode: "manual" },
      );
      expect(result.status).toBe("error");
    });

    it("judgeForEval runs the checks and writes nothing", async () => {
      store.judge = codeJudge();
      const result = await judgeForEval(
        {
          judges: store,
          traces: fakeTraces(sampleTrace(), "run_1"),
          llm: new FakeLlm([]),
          promptVersion: "v2",
        },
        scope,
        { judgeId: "jdg_1", traceId: "trace-1", expectedOutput: null },
      );
      expect(result.status).toBe("graded");
      if (result.status !== "graded") return;
      expect(result.result).toMatchObject({
        grader_id: "jdg_1",
        grader_type: "code",
        passed: false,
      });
      expect(result.checks).toHaveLength(1);
      expect(store.findings).toHaveLength(0);
    });
  });

  it("judgeForEval asks an LLM judge with the expected output as reference", async () => {
    const llm = new FakeLlm([{ output: failOutput() }]);
    const result = await judgeForEval(
      { judges: store, traces: fakeTraces(sampleTrace(), "run_1"), llm, promptVersion: "v2" },
      scope,
      { judgeId: "jdg_1", traceId: "trace-1", expectedOutput: { exact: "Not found, sorry." } },
    );
    expect(result.status).toBe("graded");
    if (result.status !== "graded") return;
    expect(result.result).toMatchObject({ grader_type: "llm", passed: false });
    expect(llm.calls[0]?.prompt).toContain("Not found, sorry.");
    expect(store.findings).toHaveLength(0);
  });

  it("skips an eval run pinned to a version that does not exist", async () => {
    const result = await runJudge(
      {
        judges: store,
        traces: fakeTraces(sampleTrace(), "run_1"),
        llm: new FakeLlm([]),
        promptVersion: "v2",
      },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "eval", judgeVersion: 9 },
    );
    expect(result).toEqual({ status: "skipped", reason: "version_not_found" });
  });

  it("can still send the v1 prompt, without corrective retries", async () => {
    const llm = new FakeLlm([
      { output: { failed: true, summary: "s", reason: "r", severity: "medium" } },
    ]);
    const result = await runJudge(
      { judges: store, traces: fakeTraces(sampleTrace()), llm, promptVersion: "v1" },
      scope,
      "trace-1",
      "jdg_1",
      { mode: "auto" },
    );
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.system).toBe(V1_JUDGE_SYSTEM_PROMPT);
    if (result.status !== "judged") throw new Error(`expected judged, got ${result.status}`);
    expect(result.judgement).toMatchObject({ verdict: "fail", severity: "medium" });
  });
});
