import type { TraceFacts } from "@inspectra/core";
import { z } from "zod";

/**
 * Trigger conditions are cheap filters that run before any LLM call, so a judge only
 * pays for traces it cares about. All conditions must match (AND); none means "always".
 */

export type { TraceFacts } from "@inspectra/core";

export const TRIGGER_FIELDS = [
  "environment",
  "name",
  "status",
  "tags",
  "model",
  "tool_name",
  "user_id",
  "session_id",
  "span_count",
  "error_count",
  "cost",
  "tokens",
  "duration_ms",
  "metadata",
] as const;

export const TRIGGER_OPS = [
  "eq",
  "neq",
  "contains",
  "not_contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
] as const;

export type TriggerField = (typeof TRIGGER_FIELDS)[number];
export type TriggerOp = (typeof TRIGGER_OPS)[number];

const NUMERIC_OPS: ReadonlySet<TriggerOp> = new Set(["gt", "gte", "lt", "lte"]);
const METADATA_KEY = /^[A-Za-z0-9_.-]{1,64}$/;

const scalar = z.union([z.string().max(200), z.number()]);

/**
 * A condition. Metadata can be written as `{field:"metadata", key:"plan"}` or as the
 * shorthand `{field:"metadata.plan"}`; the shorthand is normalised to the former.
 */
export const triggerConditionSchema = z
  .object({
    field: z.string().min(1).max(80),
    op: z.enum(TRIGGER_OPS),
    value: z.union([scalar, z.array(scalar).min(1).max(50)]),
    key: z.string().optional(),
  })
  .transform((c) =>
    c.field.startsWith("metadata.") ? { ...c, field: "metadata", key: c.field.slice(9) } : c,
  )
  .superRefine((c, ctx) => {
    if (!(TRIGGER_FIELDS as readonly string[]).includes(c.field))
      ctx.addIssue({ code: "custom", path: ["field"], message: `unknown field "${c.field}"` });
    if (c.field === "metadata" && !(c.key && METADATA_KEY.test(c.key)))
      ctx.addIssue({ code: "custom", path: ["key"], message: "metadata conditions need a key" });
    if (c.op === "in" && !Array.isArray(c.value))
      ctx.addIssue({ code: "custom", path: ["value"], message: '"in" needs a list of values' });
    if (c.op !== "in" && Array.isArray(c.value))
      ctx.addIssue({ code: "custom", path: ["value"], message: 'only "in" takes a list' });
    if (NUMERIC_OPS.has(c.op) && (typeof c.value !== "number" || !Number.isFinite(c.value)))
      ctx.addIssue({ code: "custom", path: ["value"], message: `"${c.op}" needs a number` });
  })
  .transform((c) => c as TriggerCondition);

export interface TriggerCondition {
  field: TriggerField;
  op: TriggerOp;
  value: string | number | (string | number)[];
  key?: string;
}

export const triggerConditionsSchema = z.array(triggerConditionSchema).max(20);

type FactValue = string | number | null | string[];

function factValue(facts: TraceFacts, c: TriggerCondition): FactValue {
  switch (c.field) {
    case "environment":
      return facts.environment;
    case "name":
      return facts.name;
    case "status":
      return facts.status;
    case "tags":
      return facts.tags;
    case "model":
      return facts.models;
    case "tool_name":
      return facts.toolNames;
    case "user_id":
      return facts.userId;
    case "session_id":
      return facts.sessionId;
    case "span_count":
      return facts.spanCount;
    case "error_count":
      return facts.errorCount;
    case "cost":
      return facts.cost;
    case "tokens":
      return facts.tokens;
    case "duration_ms":
      return facts.durationMs;
    case "metadata":
      return c.key !== undefined ? (facts.metadata[c.key] ?? null) : null;
  }
}

const toNumber = (v: string | number): number | null => {
  if (typeof v === "number") return v;
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Equality that lets "200" match 200, since metadata values arrive as strings. */
function same(actual: string | number, expected: string | number): boolean {
  if (typeof actual === "number" || typeof expected === "number") {
    const a = toNumber(actual);
    const e = toNumber(expected);
    return a !== null && e !== null && a === e;
  }
  return actual === expected;
}

/** Tests one scalar fact. A missing fact (null) only satisfies the negative operators. */
function testScalar(
  actual: string | number | null,
  op: TriggerOp,
  value: TriggerCondition["value"],
): boolean {
  const list = Array.isArray(value) ? value : [value];
  const first = list[0];
  if (actual === null || first === undefined) return op === "neq" || op === "not_contains";
  switch (op) {
    case "eq":
      return same(actual, first);
    case "neq":
      return !same(actual, first);
    case "contains":
      return String(actual).toLowerCase().includes(String(first).toLowerCase());
    case "not_contains":
      return !String(actual).toLowerCase().includes(String(first).toLowerCase());
    case "in":
      return list.some((v) => same(actual, v));
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const a = toNumber(actual);
      const e = toNumber(first);
      if (a === null || e === null) return false;
      if (op === "gt") return a > e;
      if (op === "gte") return a >= e;
      if (op === "lt") return a < e;
      return a <= e;
    }
  }
}

/**
 * For list facts (tags, models, tool names) positive operators mean "any element
 * matches" and negative ones mean "no element matches", which is what a user means by
 * "tags contains beta" or "model neq gpt-4o".
 */
function testList(actual: string[], op: TriggerOp, value: TriggerCondition["value"]): boolean {
  if (op === "neq") return !actual.some((a) => testScalar(a, "eq", value));
  if (op === "not_contains") return !actual.some((a) => testScalar(a, "contains", value));
  return actual.some((a) => testScalar(a, op, value));
}

export function matchesTrigger(facts: TraceFacts, condition: TriggerCondition): boolean {
  const actual = factValue(facts, condition);
  return Array.isArray(actual)
    ? testList(actual, condition.op, condition.value)
    : testScalar(actual, condition.op, condition.value);
}

/** True when every condition matches. An empty list always matches. */
export function matchesTriggers(
  facts: TraceFacts,
  conditions: readonly TriggerCondition[],
): boolean {
  return conditions.every((c) => matchesTrigger(facts, c));
}
