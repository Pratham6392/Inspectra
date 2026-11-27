import { describe, expect, it } from "vitest";
import { expectedOutputSchema } from "./expected-output";

describe("expectedOutputSchema", () => {
  it("accepts null, an exact reference and a structured expectation", () => {
    expect(expectedOutputSchema.parse(null)).toBeNull();
    expect(expectedOutputSchema.parse({ exact: { answer: 42 } })).toEqual({
      exact: { answer: 42 },
    });
    expect(expectedOutputSchema.parse({ exact: null })).toEqual({ exact: null });
    const structured = { required_tool: "search", must_contain: ["Paris"], max_latency_ms: 5000 };
    expect(expectedOutputSchema.parse(structured)).toEqual(structured);
  });

  it("rejects an empty object, unknown keys and mixed shapes", () => {
    expect(expectedOutputSchema.safeParse({}).success).toBe(false);
    expect(expectedOutputSchema.safeParse({ must_contains: ["x"] }).success).toBe(false);
    expect(expectedOutputSchema.safeParse({ exact: 1, must_contain: ["x"] }).success).toBe(false);
  });

  it("rejects bad field values", () => {
    expect(expectedOutputSchema.safeParse({ must_contain: [""] }).success).toBe(false);
    expect(expectedOutputSchema.safeParse({ max_latency_ms: 0 }).success).toBe(false);
    expect(expectedOutputSchema.safeParse({ max_latency_ms: 1.5 }).success).toBe(false);
  });
});
