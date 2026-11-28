import { describe, expect, it } from "vitest";
import { splitCitations } from "./citations";

const steps = (text: string) =>
  splitCitations(text)
    .filter((s) => s.kind === "step")
    .map((s) => (s.kind === "step" ? s.n : 0));

const rejoin = (text: string) =>
  splitCitations(text)
    .map((s) => (s.kind === "text" ? s.text : String(s.n)))
    .join("");

describe("splitCitations", () => {
  it("finds single and grouped step citations", () => {
    expect(steps("asked for A100 in [2] and [3]. Tool output [4, 5].")).toEqual([2, 3, 4, 5]);
    expect(steps("range [2-4] and en dash [6–7] and tight [8,9]")).toEqual([2, 4, 6, 7, 8, 9]);
  });

  it("keeps the original text when rejoined", () => {
    const text = "The user asked in [2, 3]; extraction at [3] produced A200 [4,5].";
    expect(rejoin(text)).toBe(text);
  });

  it("ignores brackets that are not step citations", () => {
    expect(steps("[REDACTED] value [a] and list [1, x] and [] and order [A100]")).toEqual([]);
    expect(splitCitations("no citations")).toEqual([{ kind: "text", text: "no citations" }]);
  });

  it("handles empty text", () => {
    expect(splitCitations("")).toEqual([]);
  });
});
