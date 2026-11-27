import { describe, expect, it } from "vitest";
import { categoriesSchema, outputFieldSchema, outputFieldsSchema } from "./output-fields";

describe("outputFieldSchema", () => {
  it("accepts valid fields and defaults the description", () => {
    expect(outputFieldSchema.parse({ name: "root_cause", type: "string" })).toEqual({
      name: "root_cause",
      type: "string",
      description: "",
    });
    expect(
      outputFieldSchema.safeParse({ name: "stage", type: "enum", options: ["a", "b"] }).success,
    ).toBe(true);
  });

  it.each([
    [{ name: "Root", type: "string" }],
    [{ name: "1abc", type: "string" }],
    [{ name: `a${"b".repeat(40)}`, type: "string" }],
    [{ name: "verdict", type: "string" }],
    [{ name: "data", type: "number" }],
    [{ name: "stage", type: "enum" }],
    [{ name: "stage", type: "enum", options: [] }],
    [{ name: "stage", type: "enum", options: Array.from({ length: 21 }, (_, i) => `o${i}`) }],
    [{ name: "stage", type: "enum", options: ["a", "a"] }],
    [{ name: "n", type: "number", options: ["a"] }],
    [{ name: "n", type: "date" }],
  ])("rejects %j", (input) => {
    expect(outputFieldSchema.safeParse(input).success).toBe(false);
  });

  it("limits the list to 10 unique names", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}`, type: "boolean" }));
    expect(outputFieldsSchema.safeParse(many).success).toBe(false);
    expect(outputFieldsSchema.safeParse(many.slice(0, 10)).success).toBe(true);
    expect(
      outputFieldsSchema.safeParse([
        { name: "a", type: "boolean" },
        { name: "a", type: "number" },
      ]).success,
    ).toBe(false);
  });
});

describe("categoriesSchema", () => {
  const cat = (id: string) => ({ id, what: "Something", notFor: "" });

  it("accepts up to 12 unique slugs", () => {
    expect(categoriesSchema.safeParse([cat("wrong-tool"), cat("bad_args")]).success).toBe(true);
    expect(
      categoriesSchema.safeParse(Array.from({ length: 13 }, (_, i) => cat(`c${i}`))).success,
    ).toBe(false);
  });

  it("rejects bad slugs, built-in ids, duplicates and empty descriptions", () => {
    for (const bad of [
      [cat("Bad Id")],
      [cat("none")],
      [cat("other")],
      [cat("a"), cat("a")],
      [{ id: "a", what: " " }],
    ])
      expect(categoriesSchema.safeParse(bad).success).toBe(false);
  });
});
