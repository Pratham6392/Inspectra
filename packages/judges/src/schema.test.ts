import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { OutputField } from "./output-fields";
import { buildJudgementSchema } from "./schema";

const fields: OutputField[] = [
  { name: "root_cause", type: "string", description: "Why it failed" },
  { name: "retries", type: "number", description: "" },
  { name: "user_visible", type: "boolean", description: "" },
  { name: "stage", type: "enum", description: "", options: ["plan", "act"] },
];

type JsonNode = Record<string, unknown>;

/** Visits every object node of a JSON schema. */
function walk(node: unknown, visit: (n: JsonNode) => void) {
  if (Array.isArray(node)) for (const child of node) walk(child, visit);
  else if (node && typeof node === "object") {
    visit(node as JsonNode);
    for (const child of Object.values(node)) walk(child, visit);
  }
}

describe("buildJudgementSchema", () => {
  it("orders keys evidence → reason → verdict → category → severity → summary → data", () => {
    const json = z.toJSONSchema(
      buildJudgementSchema({ categories: [], outputFields: fields }),
    ) as JsonNode;
    expect(Object.keys(json.properties as object)).toEqual([
      "evidence",
      "reason",
      "verdict",
      "category",
      "severity",
      "summary",
      "data",
    ]);
  });

  it("omits data when the judge has no output fields", () => {
    const json = z.toJSONSchema(
      buildJudgementSchema({ categories: [], outputFields: [] }),
    ) as JsonNode;
    expect(Object.keys(json.properties as object)).not.toContain("data");
  });

  it("builds the category enum from the judge's ids plus other and none", () => {
    const schema = buildJudgementSchema({ categories: [{ id: "wrong_tool" }], outputFields: [] });
    const json = z.toJSONSchema(schema) as unknown as {
      properties: { category: { enum: string[] } };
    };
    expect(json.properties.category.enum).toEqual(["wrong_tool", "other", "none"]);
  });

  it("types each data field", () => {
    const json = z.toJSONSchema(
      buildJudgementSchema({ categories: [], outputFields: fields }),
    ) as unknown as {
      properties: { data: { properties: Record<string, JsonNode> } };
    };
    const p = json.properties.data.properties;
    expect(p.root_cause?.type).toBe("string");
    expect(p.root_cause?.description).toContain("Why it failed");
    expect(p.retries?.type).toBe("number");
    expect(p.user_visible?.type).toBe("boolean");
    expect(p.stage?.enum).toEqual(["plan", "act"]);
  });

  it.each([
    ["with output fields", fields],
    ["without output fields", []],
  ])("serialises to a provider-safe JSON schema (%s)", (_label, outputFields) => {
    const schema = buildJudgementSchema({ categories: [{ id: "a" }, { id: "b" }], outputFields });
    const json = z.toJSONSchema(schema);
    walk(json, (node) => {
      expect(node).not.toHaveProperty("anyOf");
      expect(node).not.toHaveProperty("oneOf");
      expect(node).not.toHaveProperty("propertyNames");
      if ("properties" in node) {
        const keys = Object.keys(node.properties as object);
        expect(keys.length).toBeGreaterThan(0);
        expect([...(node.required as string[])].sort()).toEqual([...keys].sort());
      }
    });
  });

  it("parses a valid judgement and rejects unknown categories", () => {
    const schema = buildJudgementSchema({ categories: [{ id: "a" }], outputFields: [] });
    const ok = {
      evidence: [{ span: 1, quote: "x" }],
      reason: "r",
      verdict: "fail",
      category: "a",
      severity: "high",
      summary: "s",
    };
    expect(schema.safeParse(ok).success).toBe(true);
    expect(schema.safeParse({ ...ok, category: "zzz" }).success).toBe(false);
    expect(schema.safeParse({ ...ok, evidence: [{ span: 1.5, quote: "x" }] }).success).toBe(false);
  });

  it("is strictly binary: only pass and fail are verdicts", () => {
    const json = z.toJSONSchema(
      buildJudgementSchema({ categories: [], outputFields: [] }),
    ) as unknown as { properties: { verdict: { enum: string[] } } };
    expect(json.properties.verdict.enum).toEqual(["pass", "fail"]);
    const schema = buildJudgementSchema({ categories: [], outputFields: [] });
    const base = { evidence: [], reason: "r", category: "none", severity: "none", summary: "" };
    expect(schema.safeParse({ ...base, verdict: "pass" }).success).toBe(true);
    expect(schema.safeParse({ ...base, verdict: "unclear" }).success).toBe(false);
  });
});
