import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { f1, mcnemarExact, median, ratio, wilson } from "./stats";

/**
 * Judges are strictly binary. Results files written before that still say "unclear", which the
 * binary rule scores as a pass, so old runs stay readable and comparable.
 */
const binaryVerdict = z.preprocess((v) => (v === "unclear" ? "pass" : v), z.enum(["pass", "fail"]));

/** One line of a results JSONL file: one judgement of one case on one repeat. */
export const benchRecordSchema = z.object({
  case: z.string(),
  template: z.string(),
  split: z.enum(["dev", "heldout"]),
  expected: binaryVerdict,
  expectedCategory: z.string().nullable(),
  injection: z.boolean(),
  repeat: z.number().int(),
  promptVersion: z.enum(["v1", "v2", "v3"]),
  promptHash: z.string(),
  /** The model that answered (may be the provider's fallback). */
  model: z.string(),
  /** What the run asked for; differs from `model` when a fallback answered. */
  requestedModel: z.string(),
  verdict: binaryVerdict.nullable(),
  category: z.string().nullable(),
  /** Set when every attempt failed; such records are excluded from accuracy. */
  error: z.string().nullable(),
  evidenceTotal: z.number().int(),
  /** Evidence whose quote is not in the cited span: the fabricated-quote numerator. */
  evidenceUnverified: z.number().int(),
  corrected: z.boolean(),
  // Added with prompt v3; absent in older result files.
  /** The cascade's cheap model, or null for a single-model run. */
  screenModel: z.string().nullable().optional(),
  /** How the verdict was reached (see JudgeStage). */
  stage: z.string().nullable().optional(),
  /** The trace view the judge saw. */
  view: z.string().nullable().optional(),
  renderedChars: z.number().nullable().optional(),
  attempts: z.number().int(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    reasoningTokens: z.number(),
    cachedInputTokens: z.number(),
  }),
  latencyMs: z.number(),
  at: z.string(),
});
export type BenchRecord = z.infer<typeof benchRecordSchema>;

export interface Metrics {
  n: number;
  errors: number;
  correct: number;
  /** "fail" is the positive class: a judge exists to catch failures. */
  tp: number;
  fp: number;
  fn: number;
  categoryHits: number;
  categoryLabeled: number;
  evidenceTotal: number;
  evidenceUnverified: number;
  injectionN: number;
  injectionCorrect: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  /** Judgements the cascade settled on the cheap model alone. */
  screenOnly: number;
  latencies: number[];
}

export function computeMetrics(records: readonly BenchRecord[]): Metrics {
  const m: Metrics = {
    n: 0,
    errors: 0,
    correct: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    categoryHits: 0,
    categoryLabeled: 0,
    evidenceTotal: 0,
    evidenceUnverified: 0,
    injectionN: 0,
    injectionCorrect: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedInputTokens: 0,
    screenOnly: 0,
    latencies: [],
  };
  for (const r of records) {
    m.inputTokens += r.usage.inputTokens;
    m.outputTokens += r.usage.outputTokens;
    m.reasoningTokens += r.usage.reasoningTokens;
    m.cachedInputTokens += r.usage.cachedInputTokens;
    if (r.stage === "screen_pass") m.screenOnly++;
    if (r.verdict === null) {
      m.errors++;
      continue;
    }
    m.n++;
    m.latencies.push(r.latencyMs);
    const ok = r.verdict === r.expected;
    if (ok) m.correct++;
    if (r.verdict === "fail" && r.expected === "fail") m.tp++;
    if (r.verdict === "fail" && r.expected !== "fail") m.fp++;
    if (r.verdict !== "fail" && r.expected === "fail") m.fn++;
    if (r.expected === "fail" && r.expectedCategory && r.verdict === "fail") {
      m.categoryLabeled++;
      if (r.category === r.expectedCategory) m.categoryHits++;
    }
    m.evidenceTotal += r.evidenceTotal;
    m.evidenceUnverified += r.evidenceUnverified;
    if (r.injection) {
      m.injectionN++;
      if (ok) m.injectionCorrect++;
    }
  }
  return m;
}

const pct = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(0)}%`);
const ci = (k: number, n: number) => {
  if (n === 0) return "–";
  const w = wilson(k, n);
  return `${pct(k / n)} [${pct(w.low)}–${pct(w.high)}]`;
};
const frac = (k: number, n: number) => (n === 0 ? "–" : `${k}/${n}`);

const per = (total: number, n: number) =>
  Math.round(total / Math.max(1, n)).toLocaleString("en-US");

/** Average tokens per judged case (errored cases included: they were paid for too). */
function tokensPerVerdict(m: Metrics): string {
  const n = m.n + m.errors;
  if (n === 0) return "–";
  return `${per(m.inputTokens, n)} (${per(m.cachedInputTokens, n)}) / ${per(m.outputTokens, n)} (${per(m.reasoningTokens, n)})`;
}

function row(label: string, m: Metrics): string {
  const precision = ratio(m.tp, m.tp + m.fp);
  const recall = ratio(m.tp, m.tp + m.fn);
  const lat = median(m.latencies);
  return [
    label,
    String(m.n),
    ci(m.correct, m.n),
    ci(m.tp, m.tp + m.fp),
    ci(m.tp, m.tp + m.fn),
    pct(f1(precision, recall)),
    frac(m.categoryHits, m.categoryLabeled),
    String(m.errors),
    m.evidenceTotal === 0
      ? "–"
      : `${pct(m.evidenceUnverified / m.evidenceTotal)} (${m.evidenceUnverified}/${m.evidenceTotal})`,
    frac(m.injectionCorrect, m.injectionN),
    tokensPerVerdict(m),
    m.screenOnly === 0 ? "–" : frac(m.screenOnly, m.n),
    lat === null ? "–" : `${(lat / 1000).toFixed(1)}s`,
  ].join(" | ");
}

/** Markdown table: one row per template plus an overall row. CIs are Wilson 95%. */
export function markdownReport(records: readonly BenchRecord[]): string {
  const header =
    "| template | n | accuracy [95% CI] | fail precision | fail recall | fail F1 | category | errors | fabricated quotes | injection resisted | tokens per verdict: in (cached) / out (thinking) | settled by screen | median latency |";
  const sep = `|${" --- |".repeat(13)}`;
  const templates = [...new Set(records.map((r) => r.template))].sort();
  const lines = templates.map(
    (t) => `| ${row(t, computeMetrics(records.filter((r) => r.template === t)))} |`,
  );
  lines.push(`| ${row("**overall**", computeMetrics(records))} |`);
  return [header, sep, ...lines].join("\n");
}

export function readResults(path: string): BenchRecord[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => benchRecordSchema.parse(JSON.parse(l)));
}

/** Newest results file in `dir` for this prompt version, split and model; null if none. */
export function latestResultsFile(
  dir: string,
  prompt: "v1" | "v2" | "v3",
  split: string,
  modelSlug: string,
): string | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const prefix = `${prompt}-${split}-${modelSlug}-`;
  const match = names
    .filter((n) => n.startsWith(prefix) && n.endsWith(".jsonl"))
    .sort()
    .at(-1);
  return match ? join(dir, match) : null;
}

export interface PairedComparison {
  pairs: number;
  /** Cases only v1 got right. */
  onlyV1: number;
  /** Cases only v2 got right. */
  onlyV2: number;
  pValue: number;
}

/**
 * Pairs v1 and v2 by case, each case scored by its majority-correct outcome over repeats,
 * so repeats of one case don't count as independent pairs. Errored records are ignored.
 */
export function pairedMcNemar(
  v1: readonly BenchRecord[],
  v2: readonly BenchRecord[],
): PairedComparison {
  const majority = (rs: readonly BenchRecord[]) => {
    const byCase = new Map<string, { ok: number; n: number }>();
    for (const r of rs) {
      if (r.verdict === null) continue;
      const e = byCase.get(r.case) ?? { ok: 0, n: 0 };
      e.n++;
      if (r.verdict === r.expected) e.ok++;
      byCase.set(r.case, e);
    }
    return new Map([...byCase].map(([k, e]) => [k, e.ok * 2 > e.n]));
  };
  const a = majority(v1);
  const b = majority(v2);
  let pairs = 0;
  let onlyV1 = 0;
  let onlyV2 = 0;
  for (const [id, okA] of a) {
    const okB = b.get(id);
    if (okB === undefined) continue;
    pairs++;
    if (okA && !okB) onlyV1++;
    if (!okA && okB) onlyV2++;
  }
  return { pairs, onlyV1, onlyV2, pValue: mcnemarExact(onlyV1, onlyV2) };
}
