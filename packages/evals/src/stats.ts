/**
 * Pure eval statistics. No I/O, no randomness, no clock: the same input always gives the same
 * output, so the numbers on a run page can be recomputed and audited at any time.
 *
 * Conventions:
 * - Every verdict is binary (`true` = passed).
 * - A trial matrix is `boolean[][]`: one row per dataset item, one entry per trial of that item.
 *   Rows may have different lengths (a run that was cut short, or k changed mid-run).
 * - A rate with an empty denominator is `null`, never 0 or NaN, so the UI can show "n/a".
 */

/** Conventional significance level for the comparison and calibration views. */
export const SIGNIFICANCE_LEVEL = 0.05;

/**
 * With an exact two-sided binomial test at p = 1/2, the most lopsided split of n discordant
 * pairs (all n one way) has p = 2 * 0.5^n. That is 0.0625 for n = 5 and 0.03125 for n = 6, so
 * fewer than 6 discordant pairs can never reach p < 0.05, whatever the split.
 */
export const DEFAULT_MIN_DISCORDANT = 6;

/** Kappa below this means the judge disagrees with humans too often to be trusted unattended. */
export const KAPPA_TUNING_THRESHOLD = 0.8;

/** Below this many labelled pairs, TPR and TNR are too noisy to correct a pass rate with. */
export const MIN_CALIBRATION_PAIRS = 10;

// ---------------------------------------------------------------------------------------------
// Pass rates over a trial matrix
// ---------------------------------------------------------------------------------------------

export interface RateResult {
  /** numerator / denominator, or null when the denominator is 0. */
  rate: number | null;
  numerator: number;
  denominator: number;
  /** Items that had no trials at all and were left out of the denominator. */
  excludedItems: number;
}

function rate(numerator: number, denominator: number, excludedItems: number): RateResult {
  return {
    rate: denominator === 0 ? null : numerator / denominator,
    numerator,
    denominator,
    excludedItems,
  };
}

function countEmptyItems(trials: readonly (readonly boolean[])[]): number {
  return trials.filter((item) => item.length === 0).length;
}

/**
 * Trial-level pass rate: passed trials / all trials, pooled across items.
 *
 *   pass_rate = sum_i passed_i / sum_i n_i
 *
 * Items with more trials weigh more, which is what "share of graded trials that passed" means.
 */
export function computePassRate(trials: readonly (readonly boolean[])[]): RateResult {
  let passed = 0;
  let total = 0;
  for (const item of trials) {
    total += item.length;
    for (const trial of item) if (trial) passed += 1;
  }
  return rate(passed, total, countEmptyItems(trials));
}

/**
 * pass@k: share of items where at least one trial passed ("can the agent ever do it?").
 *
 *   pass@k = |{ i : n_i > 0 and OR_j t_ij }| / |{ i : n_i > 0 }|
 *
 * This is the empirical form over the trials actually run, not the unbiased estimator of
 * Chen et al. (2021), which needs more samples than k. Items with zero trials are excluded and
 * counted in `excludedItems`. With k = 1 it equals the pass rate.
 */
export function computePassAtK(trialResults: readonly (readonly boolean[])[]): RateResult {
  let anyPassed = 0;
  let counted = 0;
  for (const item of trialResults) {
    if (item.length === 0) continue;
    counted += 1;
    if (item.some(Boolean)) anyPassed += 1;
  }
  return rate(anyPassed, counted, countEmptyItems(trialResults));
}

/**
 * pass^k: share of items where every trial passed ("does the agent do it reliably?").
 *
 *   pass^k = |{ i : n_i > 0 and AND_j t_ij }| / |{ i : n_i > 0 }|
 *
 * Always pass^k <= pass rate <= pass@k when every item has the same number of trials.
 */
export function computePassPowK(trialResults: readonly (readonly boolean[])[]): RateResult {
  let allPassed = 0;
  let counted = 0;
  for (const item of trialResults) {
    if (item.length === 0) continue;
    counted += 1;
    if (item.every(Boolean)) allPassed += 1;
  }
  return rate(allPassed, counted, countEmptyItems(trialResults));
}

// ---------------------------------------------------------------------------------------------
// McNemar: did a candidate run change outcomes on the same items as a baseline?
// ---------------------------------------------------------------------------------------------

export interface PairedOutcome {
  baselinePassed: boolean;
  candidatePassed: boolean;
}

export interface McNemarOptions {
  /** Discordant pairs required before a result may be called significant. */
  minDiscordant?: number;
}

export interface McNemarResult {
  /** Baseline failed, candidate passed. */
  improved: number;
  /** Baseline passed, candidate failed. */
  regressed: number;
  unchangedPass: number;
  unchangedFail: number;
  n: number;
  /** improved + regressed: the only pairs that carry evidence of a change. */
  discordant: number;
  /** Exact two-sided binomial p-value on the discordant pairs; 1 when there are none. */
  pValue: number;
  isSignificant: boolean;
  /** One plain sentence for the compare view. */
  note: string;
}

/**
 * Natural log of P(X = k) for X ~ Binomial(n, 1/2), for every k in 0..maxK.
 *
 * Built by the ratio C(n, k+1) / C(n, k) = (n - k) / (k + 1) in log space, so it neither
 * overflows (C(10000, 5000) has ~3000 digits) nor underflows until the final exp.
 */
function halfBinomialLogPmf(n: number, maxK: number): number[] {
  const logs: number[] = [];
  let current = -n * Math.LN2; // log P(X = 0) = log(0.5^n)
  for (let k = 0; k <= maxK; k += 1) {
    logs.push(current);
    current += Math.log((n - k) / (k + 1));
  }
  return logs;
}

/**
 * Exact two-sided p-value for b successes vs c failures under p = 1/2:
 *
 *   p = min(1, 2 * P(X <= min(b, c))),  X ~ Binomial(b + c, 1/2)
 *
 * The distribution is symmetric, so doubling one tail is exactly the two-sided test.
 * The tail is summed with log-sum-exp; it is accurate for n up to at least 10,000 and only
 * rounds to 0 when the true value is below ~1e-308.
 */
export function exactBinomialTwoSidedP(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const logs = halfBinomialLogPmf(n, Math.min(b, c));
  const max = Math.max(...logs);
  let scaled = 0;
  for (const log of logs) scaled += Math.exp(log - max);
  const logTail = max + Math.log(scaled);
  return Math.min(1, Math.exp(logTail + Math.LN2));
}

/**
 * Exact McNemar test on paired baseline/candidate outcomes.
 *
 * Only discordant pairs (outcome flipped) inform whether the change mattered; under the null
 * hypothesis "no effect" each flip is equally likely to go either way, so the improved count is
 * Binomial(discordant, 1/2). Significant when p < 0.05 AND there are at least `minDiscordant`
 * flips (default 6, the smallest count for which p < 0.05 is reachable at all).
 */
export function computeMcNemar(
  pairs: readonly PairedOutcome[],
  options: McNemarOptions = {},
): McNemarResult {
  const minDiscordant = options.minDiscordant ?? DEFAULT_MIN_DISCORDANT;
  let improved = 0;
  let regressed = 0;
  let unchangedPass = 0;
  let unchangedFail = 0;
  for (const { baselinePassed, candidatePassed } of pairs) {
    if (baselinePassed && candidatePassed) unchangedPass += 1;
    else if (!baselinePassed && !candidatePassed) unchangedFail += 1;
    else if (candidatePassed) improved += 1;
    else regressed += 1;
  }
  const discordant = improved + regressed;
  const pValue = exactBinomialTwoSidedP(improved, regressed);
  const isSignificant = pValue < SIGNIFICANCE_LEVEL && discordant >= minDiscordant;
  return {
    improved,
    regressed,
    unchangedPass,
    unchangedFail,
    n: pairs.length,
    discordant,
    pValue,
    isSignificant,
    note: mcNemarNote({ improved, regressed, discordant, pValue, isSignificant, minDiscordant }),
  };
}

function formatP(p: number): string {
  return p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`;
}

function mcNemarNote(r: {
  improved: number;
  regressed: number;
  discordant: number;
  pValue: number;
  isSignificant: boolean;
  minDiscordant: number;
}): string {
  if (r.discordant === 0) return "No item changed outcome between the two runs.";
  const flips = `${r.improved} improved, ${r.regressed} regressed`;
  if (r.discordant < r.minDiscordant) {
    return `Too few changed items to tell (${flips}); at least ${r.minDiscordant} are needed.`;
  }
  if (!r.isSignificant) return `Not significant (${flips}, ${formatP(r.pValue)}).`;
  const direction = r.improved > r.regressed ? "Significant improvement" : "Significant regression";
  return `${direction} (${flips}, ${formatP(r.pValue)}).`;
}

// ---------------------------------------------------------------------------------------------
// Judge calibration against human labels
// ---------------------------------------------------------------------------------------------

export interface CalibrationPair {
  humanFailed: boolean;
  judgeFailed: boolean;
}

export interface JudgeCalibration {
  n: number;
  /** Both said pass. POSITIVE = pass throughout. */
  truePositives: number;
  /** Both said fail. */
  trueNegatives: number;
  /** Human fail, judge pass (the judge missed a failure). */
  falsePositives: number;
  /** Human pass, judge fail (the judge raised a false alarm). */
  falseNegatives: number;
  /** P(judge pass | human pass); null when no human said pass. */
  tpr: number | null;
  /** P(judge fail | human fail); null when no human said fail. */
  tnr: number | null;
  /** Chance-corrected agreement; null when undefined (n = 0, or both raters constant). */
  cohenKappa: number | null;
  /** True when kappa is below 0.8 or cannot be computed. */
  needsTuning: boolean;
  /** Judge pass rate being corrected; defaults to the judge pass rate within the pairs. */
  observedPassRate: number | null;
  /** Rogan–Gladen estimate of the true pass rate, clamped to [0, 1]; null when unreliable. */
  correctedPassRate: number | null;
}

/**
 * Cohen's kappa for a 2x2 table of two binary raters:
 *
 *   p_o = (TP + TN) / n
 *   p_e = P(judge pass) * P(human pass) + P(judge fail) * P(human fail)
 *   kappa = (p_o - p_e) / (1 - p_e)
 *
 * When p_e = 1 both raters gave every item the same single label: agreement is total but says
 * nothing about skill, and the formula is 0/0, so this returns null instead of guessing.
 */
function cohenKappa(tp: number, tn: number, fp: number, fn: number): number | null {
  const n = tp + tn + fp + fn;
  if (n === 0) return null;
  const observed = (tp + tn) / n;
  const judgePass = (tp + fp) / n;
  const humanPass = (tp + fn) / n;
  const chance = judgePass * humanPass + (1 - judgePass) * (1 - humanPass);
  if (chance >= 1) return null;
  return (observed - chance) / (1 - chance);
}

/**
 * How well a judge agrees with human labels, and what its pass rate would be if corrected for
 * its known error rates.
 *
 * Rogan–Gladen (1978): with sensitivity TPR and specificity TNR,
 *
 *   p_true = (p_obs + TNR - 1) / (TPR + TNR - 1), clamped to [0, 1]
 *
 * It is null when TPR + TNR <= 1 (the judge is no better than a coin, the formula divides by
 * <= 0 or flips sign), when n < 10, or when TPR or TNR is undefined.
 */
export function computeJudgeCalibration(
  pairs: readonly CalibrationPair[],
  observedPassRate?: number,
): JudgeCalibration {
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  for (const { humanFailed, judgeFailed } of pairs) {
    if (!humanFailed && !judgeFailed) tp += 1;
    else if (humanFailed && judgeFailed) tn += 1;
    else if (humanFailed) fp += 1;
    else fn += 1;
  }
  const n = pairs.length;
  const tpr = tp + fn === 0 ? null : tp / (tp + fn);
  const tnr = tn + fp === 0 ? null : tn / (tn + fp);
  const kappa = cohenKappa(tp, tn, fp, fn);
  const observed = observedPassRate ?? (n === 0 ? null : (tp + fp) / n);

  return {
    n,
    truePositives: tp,
    trueNegatives: tn,
    falsePositives: fp,
    falseNegatives: fn,
    tpr,
    tnr,
    cohenKappa: kappa,
    needsTuning: kappa === null || kappa < KAPPA_TUNING_THRESHOLD,
    observedPassRate: observed,
    correctedPassRate: roganGladen(observed, tpr, tnr, n),
  };
}

function roganGladen(
  observed: number | null,
  tpr: number | null,
  tnr: number | null,
  n: number,
): number | null {
  if (observed === null || tpr === null || tnr === null) return null;
  if (n < MIN_CALIBRATION_PAIRS) return null;
  const youden = tpr + tnr - 1;
  if (youden <= 0) return null;
  return Math.min(1, Math.max(0, (observed + tnr - 1) / youden));
}
