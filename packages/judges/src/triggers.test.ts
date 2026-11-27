import { describe, expect, it } from "vitest";
import { makeFacts } from "./test-helpers";
import { matchesTriggers, type TriggerCondition, triggerConditionSchema } from "./triggers";

const facts = makeFacts();
const match = (c: TriggerCondition) => matchesTriggers(facts, [c]);

describe("matchesTriggers", () => {
  it("matches everything when there are no conditions", () => {
    expect(matchesTriggers(facts, [])).toBe(true);
  });

  it("compares scalar string fields", () => {
    expect(match({ field: "environment", op: "eq", value: "production" })).toBe(true);
    expect(match({ field: "environment", op: "neq", value: "production" })).toBe(false);
    expect(match({ field: "name", op: "contains", value: "CHECKOUT" })).toBe(true);
    expect(match({ field: "name", op: "not_contains", value: "checkout" })).toBe(false);
    expect(match({ field: "status", op: "in", value: ["ok", "error"] })).toBe(true);
  });

  it("treats a missing field as matching only negative operators", () => {
    expect(match({ field: "session_id", op: "eq", value: "s" })).toBe(false);
    expect(match({ field: "session_id", op: "neq", value: "s" })).toBe(true);
    expect(match({ field: "session_id", op: "not_contains", value: "s" })).toBe(true);
    expect(match({ field: "metadata", key: "missing", op: "eq", value: "x" })).toBe(false);
  });

  it("uses any-element semantics for list fields, none-element for negatives", () => {
    expect(match({ field: "tags", op: "eq", value: "beta" })).toBe(true);
    expect(match({ field: "tags", op: "neq", value: "beta" })).toBe(false);
    expect(match({ field: "model", op: "contains", value: "claude" })).toBe(true);
    expect(match({ field: "tool_name", op: "not_contains", value: "ref" })).toBe(false);
    expect(match({ field: "tool_name", op: "in", value: ["x", "refund"] })).toBe(true);
  });

  it("compares numbers", () => {
    expect(match({ field: "cost", op: "gt", value: 0.01 })).toBe(true);
    expect(match({ field: "error_count", op: "gte", value: 2 })).toBe(true);
    expect(match({ field: "span_count", op: "lt", value: 12 })).toBe(false);
    expect(match({ field: "duration_ms", op: "lte", value: 9000 })).toBe(true);
    expect(match({ field: "tokens", op: "eq", value: 4000 })).toBe(true);
    expect(match({ field: "tokens", op: "in", value: [1, 4000] })).toBe(true);
  });

  it("coerces numeric metadata", () => {
    expect(match({ field: "metadata", key: "retries", op: "gt", value: 2 })).toBe(true);
    expect(match({ field: "metadata", key: "retries", op: "eq", value: 3 })).toBe(true);
    expect(match({ field: "metadata", key: "plan", op: "gt", value: 1 })).toBe(false);
    expect(match({ field: "metadata", key: "plan", op: "eq", value: "pro" })).toBe(true);
  });

  it("requires every condition (AND)", () => {
    expect(
      matchesTriggers(facts, [
        { field: "environment", op: "eq", value: "production" },
        { field: "cost", op: "gt", value: 1 },
      ]),
    ).toBe(false);
  });
});

describe("triggerConditionSchema", () => {
  it("normalises the metadata.<key> shorthand", () => {
    expect(
      triggerConditionSchema.parse({ field: "metadata.plan", op: "eq", value: "pro" }),
    ).toEqual({
      field: "metadata",
      key: "plan",
      op: "eq",
      value: "pro",
    });
  });

  it.each([
    [{ field: "nope", op: "eq", value: "x" }],
    [{ field: "metadata", op: "eq", value: "x" }],
    [{ field: "status", op: "in", value: "ok" }],
    [{ field: "status", op: "eq", value: ["ok"] }],
    [{ field: "cost", op: "gt", value: "1" }],
    [{ field: "cost", op: "like", value: 1 }],
  ])("rejects %j", (input) => {
    expect(triggerConditionSchema.safeParse(input).success).toBe(false);
  });
});
