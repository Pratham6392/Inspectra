import type { ExpectedOutput, TraceDetail } from "@inspectra/core";
import { describe, expect, it } from "vitest";
import {
  type CodeCheckInput,
  codeCheckConfigSchema,
  codeCheckSchema,
  codeGraderId,
  regexProblem,
  rootOutput,
  runCodeChecks,
} from "./code-graders";
import { makeSpan, makeTrace } from "./test-helpers";

/** Root span with the given output, a 2.5 s run (see makeTrace), plus any extra spans. */
function traceWith(output: string | null, extra: Parameters<typeof makeSpan>[0][] = []) {
  return makeTrace([
    makeSpan({ spanId: "root", kind: "agent", output }),
    ...extra.map((s) => makeSpan({ parentSpanId: "root", ...s })),
  ]);
}

function run(trace: TraceDetail, check: CodeCheckInput, expected: ExpectedOutput = null) {
  const [result] = runCodeChecks(trace, [codeCheckSchema.parse(check)], expected);
  if (!result) throw new Error("expected one result");
  return result;
}

describe("codeCheckConfigSchema", () => {
  it("accepts every check type and applies defaults", () => {
    const config = codeCheckConfigSchema.parse({
      checks: [
        { type: "valid_json", required_keys: ["answer"] },
        { type: "max_latency_ms", threshold_ms: 1000 },
        { type: "no_error_spans" },
        { type: "required_tool", tool_name: "search", args: [{ key: "q", value: "x" }] },
        { type: "text_match", mode: "contains", pattern: "hi" },
        { type: "expected_match" },
      ],
    });
    expect(config.checks[4]).toMatchObject({ case_sensitive: false });
  });

  it("rejects unknown types, typos and empty configs", () => {
    expect(() => codeCheckSchema.parse({ type: "llm_vibes" })).toThrow();
    expect(() => codeCheckSchema.parse({ type: "no_error_spans", extra: 1 })).toThrow();
    expect(() => codeCheckSchema.parse({ type: "max_latency_ms", threshold_ms: -1 })).toThrow();
    expect(() => codeCheckConfigSchema.parse({ checks: [] })).toThrow();
    expect(() =>
      codeCheckSchema.parse({ type: "required_tool", tool_name: "t", args: [{ key: "a" }] }),
    ).toThrow(/value is required/);
  });

  it("rejects unsafe or invalid regexes", () => {
    for (const pattern of ["(a+)+$", "(\\w*)*", "(?:ab+){2,}", "(a)\\1", "([a-z"]) {
      expect(() => codeCheckSchema.parse({ type: "text_match", mode: "regex", pattern })).toThrow();
    }
    expect(() =>
      codeCheckSchema.parse({ type: "text_match", mode: "regex", pattern: "^order #\\d+$" }),
    ).not.toThrow();
  });
});

describe("regexProblem", () => {
  it("allows plain quantifiers and flags nested ones", () => {
    expect(regexProblem("\\d{3}-\\d{4}")).toBeNull();
    expect(regexProblem("(ab)+c")).toBeNull();
    expect(regexProblem("(a{1,3})+")).toMatch(/nested/);
    expect(regexProblem("x".repeat(201))).toMatch(/longer/);
  });
});

describe("rootOutput", () => {
  it("prefers the root span's output", () => {
    const trace = traceWith("final", [{ spanId: "llm", output: "inner" }]);
    expect(rootOutput(trace.spans)).toBe("final");
  });

  it("falls back to the last span that ended with an output", () => {
    const trace = makeTrace([
      makeSpan({ spanId: "root", output: null, endTime: new Date(5_000) }),
      makeSpan({ spanId: "a", parentSpanId: "root", output: "early", endTime: new Date(1_000) }),
      makeSpan({ spanId: "b", parentSpanId: "root", output: "late", endTime: new Date(2_000) }),
      makeSpan({ spanId: "c", parentSpanId: "root", output: null, endTime: new Date(3_000) }),
    ]);
    expect(rootOutput(trace.spans)).toBe("late");
  });

  it("treats a span whose parent is missing as a root", () => {
    const trace = makeTrace([makeSpan({ spanId: "orphan", parentSpanId: "gone", output: "o" })]);
    expect(rootOutput(trace.spans)).toBe("o");
  });

  it("is null when nothing recorded an output", () => {
    expect(rootOutput(traceWith(null).spans)).toBeNull();
  });
});

describe("runCodeChecks", () => {
  it("returns one binary code result per check with a stable id", () => {
    const checks = [
      codeCheckSchema.parse({ type: "no_error_spans" }),
      codeCheckSchema.parse({ type: "max_latency_ms", threshold_ms: 10 }),
    ];
    const results = runCodeChecks(traceWith("x"), checks);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.grader_type)).toEqual(["code", "code"]);
    expect(results.map((r) => r.passed)).toEqual([true, false]);
    expect(results[1]?.grader_id).toBe(runCodeChecks(traceWith("y"), checks)[1]?.grader_id);
    expect(results[0]?.grader_id).not.toBe(results[1]?.grader_id);
  });

  it("gives the same id regardless of key order and different ids for different configs", () => {
    const a = codeCheckSchema.parse({ type: "text_match", mode: "contains", pattern: "x" });
    const b = codeCheckSchema.parse({ pattern: "x", mode: "contains", type: "text_match" });
    const c = codeCheckSchema.parse({ type: "text_match", mode: "contains", pattern: "y" });
    expect(codeGraderId(a)).toBe(codeGraderId(b));
    expect(codeGraderId(a)).not.toBe(codeGraderId(c));
    expect(codeGraderId(a)).toMatch(/^cg_/);
  });
});

describe("valid_json", () => {
  it("passes on JSON output and fails on prose", () => {
    expect(run(traceWith('{"a":1}'), { type: "valid_json" }).passed).toBe(true);
    const bad = run(traceWith("Sure! here it is"), { type: "valid_json" });
    expect(bad.passed).toBe(false);
    expect(bad.reason).toContain("Sure! here it is");
  });

  it("checks required keys, including dotted paths", () => {
    const trace = traceWith('{"answer":"x","meta":{"source":"kb"}}');
    expect(
      run(trace, { type: "valid_json", required_keys: ["answer", "meta.source"] }).passed,
    ).toBe(true);
    const missing = run(trace, { type: "valid_json", required_keys: ["answer", "citations"] });
    expect(missing.passed).toBe(false);
    expect(missing.reason).toBe("JSON output is missing keys: citations");
  });

  it("fails when there is no output", () => {
    expect(run(traceWith(null), { type: "valid_json" }).reason).toMatch(/no final output/);
  });
});

describe("max_latency_ms", () => {
  it("compares the run's wall-clock duration with the limit (inclusive)", () => {
    expect(run(traceWith("x"), { type: "max_latency_ms", threshold_ms: 2_500 }).passed).toBe(true);
    const slow = run(traceWith("x"), { type: "max_latency_ms", threshold_ms: 2_000 });
    expect(slow.passed).toBe(false);
    expect(slow.reason).toBe("run took 2500 ms, over the 2000 ms limit");
  });
});

describe("no_error_spans", () => {
  it("names the spans that errored", () => {
    const trace = traceWith("x", [
      { spanId: "s1", name: "fetch", status: "error" },
      { spanId: "s2", name: "parse", status: "ok" },
    ]);
    const result = run(trace, { type: "no_error_spans" });
    expect(result.passed).toBe(false);
    expect(result.reason).toBe("1 span(s) errored: fetch");
    expect(run(traceWith("x"), { type: "no_error_spans" }).passed).toBe(true);
  });
});

describe("required_tool", () => {
  const trace = traceWith("x", [
    { spanId: "t1", kind: "tool", name: "search", input: '{"query":"refund policy","limit":5}' },
    {
      spanId: "t2",
      kind: "llm",
      name: "chat",
      attributes: { "tool.name": "lookup_order" },
      input: JSON.stringify({ arguments: JSON.stringify({ order: { id: 42 } }) }),
    },
  ]);

  it("finds tools by span name or tool-name attribute", () => {
    expect(run(trace, { type: "required_tool", tool_name: "search" }).passed).toBe(true);
    expect(run(trace, { type: "required_tool", tool_name: "lookup_order" }).passed).toBe(true);
    const missing = run(trace, { type: "required_tool", tool_name: "refund" });
    expect(missing.passed).toBe(false);
    expect(missing.reason).toBe('tool "refund" was never called');
  });

  it("asserts arguments, including wrapped and nested ones", () => {
    expect(
      run(trace, {
        type: "required_tool",
        tool_name: "search",
        args: [
          { key: "query", value: "refund policy" },
          { key: "limit", value: 5 },
        ],
      }).passed,
    ).toBe(true);
    expect(
      run(trace, {
        type: "required_tool",
        tool_name: "lookup_order",
        args: [{ key: "order.id", value: 42 }],
      }).passed,
    ).toBe(true);
    const wrong = run(trace, {
      type: "required_tool",
      tool_name: "search",
      args: [{ key: "limit", value: 10 }],
    });
    expect(wrong.passed).toBe(false);
    expect(wrong.reason).toContain("limit=10");
    expect(wrong.reason).toContain("refund policy");
  });

  it("needs all assertions to hold on one call", () => {
    const twoCalls = traceWith("x", [
      { spanId: "a", kind: "tool", name: "search", input: '{"q":"a","n":1}' },
      { spanId: "b", kind: "tool", name: "search", input: '{"q":"b","n":2}' },
    ]);
    const args = (q: string, n: number) => [
      { key: "q", value: q },
      { key: "n", value: n },
    ];
    expect(
      run(twoCalls, { type: "required_tool", tool_name: "search", args: args("b", 2) }).passed,
    ).toBe(true);
    expect(
      run(twoCalls, { type: "required_tool", tool_name: "search", args: args("a", 2) }).passed,
    ).toBe(false);
  });
});

describe("text_match", () => {
  const trace = traceWith("Your Refund has been issued.");

  it("contains and not_contains are case-insensitive by default", () => {
    expect(run(trace, { type: "text_match", mode: "contains", pattern: "refund" }).passed).toBe(
      true,
    );
    expect(
      run(trace, { type: "text_match", mode: "contains", pattern: "refund", case_sensitive: true })
        .passed,
    ).toBe(false);
    const forbidden = run(trace, { type: "text_match", mode: "not_contains", pattern: "REFUND" });
    expect(forbidden.passed).toBe(false);
    expect(forbidden.reason).toBe('output contains forbidden "REFUND"');
    expect(run(trace, { type: "text_match", mode: "not_contains", pattern: "sorry" }).passed).toBe(
      true,
    );
  });

  it("matches regexes", () => {
    expect(run(trace, { type: "text_match", mode: "regex", pattern: "^your refund" }).passed).toBe(
      true,
    );
    expect(
      run(trace, { type: "text_match", mode: "regex", pattern: "^your", case_sensitive: true })
        .passed,
    ).toBe(false);
  });

  it("refuses to run an unsafe regex that bypassed the schema", () => {
    const [result] = runCodeChecks(trace, [
      { type: "text_match", mode: "regex", pattern: "(a+)+$", case_sensitive: false },
    ]);
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/was not run/);
  });

  it("fails without output", () => {
    expect(
      run(traceWith(null), { type: "text_match", mode: "not_contains", pattern: "x" }).passed,
    ).toBe(false);
  });
});

describe("expected_match", () => {
  const check = { type: "expected_match" } as const;

  it("passes with 'no expectation' when expected is null", () => {
    const result = run(traceWith("anything"), check, null);
    expect(result).toMatchObject({ passed: true, reason: "no expectation" });
  });

  it("compares parsed JSON output exactly, ignoring key order", () => {
    const trace = traceWith('{"b":[1,2],"a":"x"}');
    expect(run(trace, check, { exact: { a: "x", b: [1, 2] } }).passed).toBe(true);
    const diff = run(trace, check, { exact: { a: "x", b: [2, 1] } });
    expect(diff.passed).toBe(false);
    expect(diff.reason).toContain("differs from expected");
  });

  it("compares plain-text output as a string", () => {
    expect(run(traceWith("Paris"), check, { exact: "Paris" }).passed).toBe(true);
    expect(run(traceWith("paris"), check, { exact: "Paris" }).passed).toBe(false);
    expect(run(traceWith(null), check, { exact: "Paris" }).passed).toBe(false);
  });

  it("checks every structured field", () => {
    const trace = traceWith("Refund issued for order 42", [
      { spanId: "t", kind: "tool", name: "issue_refund" },
    ]);
    const ok = run(trace, check, {
      required_tool: "issue_refund",
      must_contain: ["order 42"],
      must_not_contain: ["sorry"],
      max_latency_ms: 3_000,
    });
    expect(ok.passed).toBe(true);
    expect(ok.reason).toContain('called "issue_refund"');

    expect(run(trace, check, { required_tool: "escalate" }).reason).toBe(
      'tool "escalate" was never called',
    );
    expect(run(trace, check, { must_contain: ["order 43"] }).reason).toBe(
      'output does not contain expected "order 43"',
    );
    expect(run(trace, check, { must_not_contain: ["Refund"] }).passed).toBe(false);
    expect(run(trace, check, { max_latency_ms: 1_000 }).passed).toBe(false);
  });
});
