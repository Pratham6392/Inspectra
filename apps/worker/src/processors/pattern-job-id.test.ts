import { describe, expect, it } from "vitest";
import { patternAssignJobId } from "./pattern-job-id";

describe("patternAssignJobId", () => {
  it("is stable for the same write, so a retried judge job does not group twice", () => {
    expect(patternAssignJobId("fnd_1", 2, "abc")).toBe(patternAssignJobId("fnd_1", 2, "abc"));
  });

  it("changes on a re-judge at the same version (BullMQ drops ids it still retains)", () => {
    expect(patternAssignJobId("fnd_1", 2, "abc")).not.toBe(patternAssignJobId("fnd_1", 2, "abd"));
  });

  it("changes with the judge version", () => {
    expect(patternAssignJobId("fnd_1", 2, "abc")).not.toBe(patternAssignJobId("fnd_1", 3, "abc"));
  });

  it("keeps findings apart and avoids ':' (BullMQ rejects custom ids containing it)", () => {
    const id = patternAssignJobId("fnd_1", 2, "abc");
    expect(id).not.toBe(patternAssignJobId("fnd_2", 2, "abc"));
    expect(id).not.toContain(":");
  });
});
