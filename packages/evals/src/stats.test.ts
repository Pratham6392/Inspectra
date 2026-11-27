import { describe, expect, it } from "vitest";
import {
  type CalibrationPair,
  computeJudgeCalibration,
  computeMcNemar,
  computePassAtK,
  computePassPowK,
  computePassRate,
  DEFAULT_MIN_DISCORDANT,
  exactBinomialTwoSidedP,
  type PairedOutcome,
} from "./stats";

const T = true;
const F = false;

function repeat<V>(value: V, count: number): V[] {
  return Array.from({ length: count }, () => value);
}

/** Builds McNemar pairs from the four cell counts. */
function mcnemarPairs(cells: { tt: number; ff: number; ft: number; tf: number }): PairedOutcome[] {
  return [
    ...repeat({ baselinePassed: T, candidatePassed: T }, cells.tt),
    ...repeat({ baselinePassed: F, candidatePassed: F }, cells.ff),
    ...repeat({ baselinePassed: F, candidatePassed: T }, cells.ft),
    ...repeat({ baselinePassed: T, candidatePassed: F }, cells.tf),
  ];
}

/** Builds calibration pairs from a 2x2 table where POSITIVE = pass. */
function calibrationPairs(cells: {
  bothPass: number;
  bothFail: number;
  humanFailJudgePass: number;
  humanPassJudgeFail: number;
}): CalibrationPair[] {
  return [
    ...repeat({ humanFailed: F, judgeFailed: F }, cells.bothPass),
    ...repeat({ humanFailed: T, judgeFailed: T }, cells.bothFail),
    ...repeat({ humanFailed: T, judgeFailed: F }, cells.humanFailJudgePass),
    ...repeat({ humanFailed: F, judgeFailed: T }, cells.humanPassJudgeFail),
  ];
}

describe("pass rates", () => {
  it("returns null rates for no items at all", () => {
    for (const compute of [computePassRate, computePassAtK, computePassPowK]) {
      expect(compute([])).toEqual({ rate: null, numerator: 0, denominator: 0, excludedItems: 0 });
    }
  });

  it("excludes and reports items with zero trials", () => {
    const trials = [[], [T], [], [F]];
    expect(computePassAtK(trials)).toEqual({
      rate: 0.5,
      numerator: 1,
      denominator: 2,
      excludedItems: 2,
    });
    expect(computePassPowK(trials).excludedItems).toBe(2);
    expect(computePassRate(trials)).toMatchObject({ rate: 0.5, denominator: 2, excludedItems: 2 });
  });

  it("returns null when every item has zero trials", () => {
    expect(computePassAtK([[], []])).toMatchObject({ rate: null, excludedItems: 2 });
  });

  it("collapses to the same number when k = 1", () => {
    const trials = [[T], [F], [T], [T]];
    expect(computePassRate(trials).rate).toBe(0.75);
    expect(computePassAtK(trials).rate).toBe(0.75);
    expect(computePassPowK(trials).rate).toBe(0.75);
  });

  it("separates ever-passes from always-passes when k = 5", () => {
    // Item 1 always passes, item 2 passes once, item 3 never passes, item 4 passes 3 of 5.
    const trials = [
      [T, T, T, T, T],
      [F, F, T, F, F],
      [F, F, F, F, F],
      [T, F, T, T, F],
    ];
    expect(computePassRate(trials)).toMatchObject({ rate: 9 / 20, numerator: 9, denominator: 20 });
    expect(computePassAtK(trials)).toMatchObject({ rate: 3 / 4, numerator: 3, denominator: 4 });
    expect(computePassPowK(trials)).toMatchObject({ rate: 1 / 4, numerator: 1, denominator: 4 });
  });

  it("pools trials across items with mixed trial counts", () => {
    const trials = [[T, T, T, F], [F], [T, T]];
    // 5 of 7 trials passed; items 1 and 3 have a pass; only item 3 passed every trial.
    expect(computePassRate(trials).rate).toBe(5 / 7);
    expect(computePassAtK(trials).rate).toBe(2 / 3);
    expect(computePassPowK(trials).rate).toBe(1 / 3);
  });
});

describe("exactBinomialTwoSidedP", () => {
  // Reference values computed exactly with Python fractions and math.comb.
  it.each([
    [0, 0, 1],
    [0, 5, 0.0625], // 2 * 1/32
    [5, 0, 0.0625],
    [1, 4, 0.375], // 2 * (1 + 5)/32
    [0, 6, 0.03125], // 2 * 1/64
    [1, 9, 0.021484375], // 2 * 11/1024
    [2, 8, 0.109375], // 2 * 56/1024
    [7, 2, 0.1796875], // 2 * 46/512
    [10, 0, 0.001953125],
    [3, 3, 1],
  ])("b=%i c=%i gives p=%f", (b, c, expected) => {
    expect(exactBinomialTwoSidedP(b, c)).toBeCloseTo(expected, 12);
  });

  it("stays accurate at n = 10,000", () => {
    expect(exactBinomialTwoSidedP(4900, 5100)).toBeCloseTo(0.04658552770494739, 10);
    expect(exactBinomialTwoSidedP(4800, 5200) / 6.593515598672442e-5).toBeCloseTo(1, 9);
    expect(exactBinomialTwoSidedP(4000, 6000) / 1.7404316412268784e-89).toBeCloseTo(1, 8);
    expect(exactBinomialTwoSidedP(5000, 5000)).toBe(1);
  });

  it("is symmetric in b and c", () => {
    expect(exactBinomialTwoSidedP(3, 11)).toBe(exactBinomialTwoSidedP(11, 3));
  });
});

describe("computeMcNemar", () => {
  it("handles no pairs", () => {
    const result = computeMcNemar([]);
    expect(result).toMatchObject({ n: 0, discordant: 0, pValue: 1, isSignificant: false });
    expect(result.note).toMatch(/No item changed/);
  });

  it("counts the four cells", () => {
    const result = computeMcNemar(mcnemarPairs({ tt: 4, ff: 3, ft: 2, tf: 1 }));
    expect(result).toMatchObject({
      improved: 2,
      regressed: 1,
      unchangedPass: 4,
      unchangedFail: 3,
      n: 10,
      discordant: 3,
    });
  });

  it("gives p = 1 with only concordant pairs", () => {
    const result = computeMcNemar(mcnemarPairs({ tt: 20, ff: 5, ft: 0, tf: 0 }));
    expect(result.pValue).toBe(1);
    expect(result.isSignificant).toBe(false);
  });

  it("cannot be significant with 5 discordant pairs, even a 5/0 split", () => {
    const result = computeMcNemar(mcnemarPairs({ tt: 50, ff: 50, ft: 5, tf: 0 }));
    expect(result.pValue).toBeCloseTo(0.0625, 12);
    expect(result.isSignificant).toBe(false);
    expect(result.note).toMatch(/Too few changed items/);
  });

  it("is significant at the smallest possible count: a 6/0 split", () => {
    expect(DEFAULT_MIN_DISCORDANT).toBe(6);
    const result = computeMcNemar(mcnemarPairs({ tt: 0, ff: 0, ft: 6, tf: 0 }));
    expect(result.pValue).toBeCloseTo(0.03125, 12);
    expect(result.isSignificant).toBe(true);
    expect(result.note).toBe("Significant improvement (6 improved, 0 regressed, p = 0.031).");
  });

  it("reports a significant regression", () => {
    const result = computeMcNemar(mcnemarPairs({ tt: 30, ff: 10, ft: 1, tf: 9 }));
    expect(result.pValue).toBeCloseTo(0.021484375, 12);
    expect(result.isSignificant).toBe(true);
    expect(result.note).toMatch(/^Significant regression/);
  });

  it("reports a non-significant change with enough pairs", () => {
    const result = computeMcNemar(mcnemarPairs({ tt: 30, ff: 10, ft: 8, tf: 2 }));
    expect(result.pValue).toBeCloseTo(0.109375, 12);
    expect(result.isSignificant).toBe(false);
    expect(result.note).toBe("Not significant (8 improved, 2 regressed, p = 0.109).");
  });

  it("honours a stricter minDiscordant", () => {
    const pairs = mcnemarPairs({ tt: 0, ff: 0, ft: 10, tf: 0 });
    expect(computeMcNemar(pairs).isSignificant).toBe(true);
    expect(computeMcNemar(pairs, { minDiscordant: 12 }).isSignificant).toBe(false);
  });
});

describe("computeJudgeCalibration", () => {
  it("handles no pairs", () => {
    expect(computeJudgeCalibration([])).toEqual({
      n: 0,
      truePositives: 0,
      trueNegatives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      tpr: null,
      tnr: null,
      cohenKappa: null,
      needsTuning: true,
      observedPassRate: null,
      correctedPassRate: null,
    });
  });

  it("matches the worked example in docs/learn/03-llm-as-judge.md", () => {
    // Human failed 16 (judge agreed on 12), human passed 34 (judge agreed on 31).
    const result = computeJudgeCalibration(
      calibrationPairs({
        bothPass: 31,
        bothFail: 12,
        humanFailJudgePass: 4,
        humanPassJudgeFail: 3,
      }),
    );
    expect(result.n).toBe(50);
    expect(result.tpr).toBeCloseTo(31 / 34, 12);
    expect(result.tnr).toBeCloseTo(0.75, 12);
    // p_o = 0.86, p_e = 0.7 * 0.68 + 0.3 * 0.32 = 0.572, kappa = 0.288 / 0.428.
    expect(result.cohenKappa).toBeCloseTo(0.288 / 0.428, 12);
    expect(result.needsTuning).toBe(true);
    expect(result.observedPassRate).toBeCloseTo(0.7, 12);
    // (0.7 + 0.75 - 1) / (31/34 + 0.75 - 1) = 0.45 / (45/68) = 0.68
    expect(result.correctedPassRate).toBeCloseTo(0.68, 12);
  });

  it("gives kappa 1 and no correction needed for perfect agreement", () => {
    const result = computeJudgeCalibration(
      calibrationPairs({ bothPass: 8, bothFail: 4, humanFailJudgePass: 0, humanPassJudgeFail: 0 }),
    );
    expect(result).toMatchObject({ tpr: 1, tnr: 1, cohenKappa: 1, needsTuning: false });
    expect(result.correctedPassRate).toBeCloseTo(8 / 12, 12);
  });

  it("returns null kappa when both raters are constant (chance agreement = 1)", () => {
    const result = computeJudgeCalibration(
      calibrationPairs({ bothPass: 12, bothFail: 0, humanFailJudgePass: 0, humanPassJudgeFail: 0 }),
    );
    expect(result.cohenKappa).toBeNull();
    expect(result.needsTuning).toBe(true);
    // No human said fail, so TNR and the correction are undefined.
    expect(result.tnr).toBeNull();
    expect(result.correctedPassRate).toBeNull();
  });

  it("gives kappa 0 for a judge that always passes", () => {
    // docs/learn sanity check: agreement 0.68 equals chance, so kappa is 0.
    const result = computeJudgeCalibration(
      calibrationPairs({
        bothPass: 34,
        bothFail: 0,
        humanFailJudgePass: 16,
        humanPassJudgeFail: 0,
      }),
    );
    expect(result.cohenKappa).toBeCloseTo(0, 12);
    expect(result.tpr).toBe(1);
    expect(result.tnr).toBe(0);
    // TPR + TNR = 1: no better than chance, nothing to correct with.
    expect(result.correctedPassRate).toBeNull();
  });

  it("returns no correction when TPR + TNR < 1", () => {
    const result = computeJudgeCalibration(
      calibrationPairs({ bothPass: 2, bothFail: 2, humanFailJudgePass: 8, humanPassJudgeFail: 8 }),
    );
    expect(result.tpr).toBeCloseTo(0.2, 12);
    expect(result.tnr).toBeCloseTo(0.2, 12);
    expect(result.cohenKappa).toBeLessThan(0);
    expect(result.correctedPassRate).toBeNull();
  });

  it("returns no correction below 10 pairs", () => {
    const result = computeJudgeCalibration(
      calibrationPairs({ bothPass: 5, bothFail: 4, humanFailJudgePass: 0, humanPassJudgeFail: 0 }),
    );
    expect(result.cohenKappa).toBe(1);
    expect(result.correctedPassRate).toBeNull();
  });

  it("corrects a supplied production pass rate and clamps to [0, 1]", () => {
    const pairs = calibrationPairs({
      bothPass: 18,
      bothFail: 8,
      humanFailJudgePass: 2,
      humanPassJudgeFail: 2,
    });
    // TPR = 0.9, TNR = 0.8, Youden = 0.7.
    expect(computeJudgeCalibration(pairs, 0.6).correctedPassRate).toBeCloseTo(0.4 / 0.7, 12);
    expect(computeJudgeCalibration(pairs, 0.6).observedPassRate).toBe(0.6);
    // (0.1 + 0.8 - 1) / 0.7 < 0 → 0; (1 + 0.8 - 1) / 0.7 > 1 → 1.
    expect(computeJudgeCalibration(pairs, 0.1).correctedPassRate).toBe(0);
    expect(computeJudgeCalibration(pairs, 1).correctedPassRate).toBe(1);
  });
});
