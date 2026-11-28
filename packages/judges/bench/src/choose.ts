/**
 * Picks the judge configuration to use from benchmark runs.
 *
 *   pnpm --filter @inspectra/judges bench:choose -- --split dev [--max-f1-drop 0.05]
 *
 * Reads the latest results file per configuration (prompt version + model + screen model) for
 * the split, prints accuracy, F1, tokens and cost side by side, and recommends the cheapest
 * configuration whose quality is within the allowed drop of the best one. Quality first: a
 * cheap judge that misses failures costs more than it saves.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { estimateCost } from "@inspectra/otel";
import { SPLITS, type Split } from "./fixtures";
import { type BenchRecord, computeMetrics, readResults } from "./report";
import { f1, ratio, wilson } from "./stats";

const RESULTS_DIR = join(import.meta.dirname, "..", "results");

/** Output tokens usually cost several times input; used only when a model has no price. */
const OUTPUT_TOKEN_WEIGHT = 4;

export interface ConfigSummary {
  config: string;
  file: string;
  cases: number;
  errors: number;
  accuracy: number;
  accuracyLow: number;
  f1: number;
  recall: number;
  /** Average tokens per judged case. */
  inputPerVerdict: number;
  cachedPerVerdict: number;
  outputPerVerdict: number;
  /** USD per 1,000 judgements, or null when a model that answered has no price. */
  costPer1k: number | null;
  /** Price-free cost proxy: input + 4 x output tokens per verdict. */
  weightedTokens: number;
  settledByScreen: number | null;
}

/** "v3-dev-gemini-3.5-flash+gemini-3.5-flash-lite-2026-…jsonl" → "v3 gemini-3.5-flash+gemini-3.5-flash-lite". */
function configOf(name: string, split: Split): { prompt: string; config: string } | null {
  const m = new RegExp(`^(v\\d)-${split}-(.+)-(\\d{4}-\\d{2}-\\d{2}T.+)\\.jsonl$`).exec(name);
  return m ? { prompt: m[1] as string, config: `${m[1]} ${m[2]}` } : null;
}

export function summarise(config: string, file: string, records: BenchRecord[]): ConfigSummary {
  const m = computeMetrics(records);
  const judged = m.n + m.errors;
  const precision = ratio(m.tp, m.tp + m.fp);
  const recall = ratio(m.tp, m.tp + m.fn);
  let cost = 0;
  let priced = true;
  for (const r of records) {
    const c = estimateCost(r.model, r.usage.inputTokens, r.usage.outputTokens);
    if (c === null) priced = false;
    else cost += c;
  }
  const perVerdict = (total: number) => total / Math.max(1, judged);
  const screened = records.some((r) => r.screenModel);
  return {
    config,
    file,
    cases: m.n,
    errors: m.errors,
    accuracy: ratio(m.correct, m.n) ?? 0,
    accuracyLow: m.n === 0 ? 0 : wilson(m.correct, m.n).low,
    f1: f1(precision, recall) ?? 0,
    recall: recall ?? 0,
    inputPerVerdict: perVerdict(m.inputTokens),
    cachedPerVerdict: perVerdict(m.cachedInputTokens),
    outputPerVerdict: perVerdict(m.outputTokens),
    costPer1k: priced && judged > 0 ? (cost / judged) * 1000 : null,
    weightedTokens: perVerdict(m.inputTokens + OUTPUT_TOKEN_WEIGHT * m.outputTokens),
    settledByScreen: screened && m.n > 0 ? m.screenOnly / m.n : null,
  };
}

/**
 * The cheapest configuration whose fail-F1 and accuracy are each within `maxDrop` of the best
 * configuration's. Cost is compared in USD when every candidate is priced, otherwise with the
 * weighted-token proxy.
 */
export function recommend(
  summaries: readonly ConfigSummary[],
  maxDrop: number,
): { pick: ConfigSummary; best: ConfigSummary; by: "cost" | "tokens" } | null {
  const usable = summaries.filter((s) => s.cases > 0);
  if (usable.length === 0) return null;
  const best = [...usable].sort(
    (a, b) => b.f1 - a.f1 || b.accuracy - a.accuracy,
  )[0] as ConfigSummary;
  const eligible = usable.filter(
    (s) => s.f1 >= best.f1 - maxDrop && s.accuracy >= best.accuracy - maxDrop,
  );
  const allPriced = eligible.every((s) => s.costPer1k !== null);
  const cost = (s: ConfigSummary) => (allPriced ? (s.costPer1k as number) : s.weightedTokens);
  const pick = [...eligible].sort((a, b) => cost(a) - cost(b))[0] as ConfigSummary;
  return { pick, best, by: allPriced ? "cost" : "tokens" };
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const num = (v: number) => Math.round(v).toLocaleString("en-US");

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: {
      split: { type: "string", default: "dev" },
      "max-f1-drop": { type: "string", default: "0.05" },
    },
  });
  const split = values.split as Split;
  if (!SPLITS.includes(split)) throw new Error(`--split must be one of ${SPLITS.join(", ")}`);
  const maxDrop = Number(values["max-f1-drop"]);
  if (!(maxDrop >= 0 && maxDrop < 1)) throw new Error("--max-f1-drop must be between 0 and 1");

  let names: string[] = [];
  try {
    names = readdirSync(RESULTS_DIR);
  } catch {
    // no results yet
  }
  // Latest file per configuration (file names sort by their timestamp).
  const latest = new Map<string, string>();
  for (const name of names.sort()) {
    const c = configOf(name, split);
    if (c) latest.set(c.config, name);
  }
  if (latest.size === 0) {
    console.log(`No ${split} results in ${RESULTS_DIR}. Run the bench first.`);
    return;
  }

  const summaries = [...latest].map(([config, name]) => {
    const file = join(RESULTS_DIR, name);
    return summarise(config, file, readResults(file));
  });

  console.log(`## Judge configurations on ${split}\n`);
  console.log(
    "| config | cases | accuracy [95% low] | fail F1 | fail recall | tokens/verdict in (cached) / out | cost per 1k | settled by screen |",
  );
  console.log(`|${" --- |".repeat(8)}`);
  for (const s of [...summaries].sort((a, b) => b.f1 - a.f1)) {
    console.log(
      `| ${s.config} | ${s.cases}${s.errors ? ` (+${s.errors} err)` : ""} | ${pct(s.accuracy)} [${pct(s.accuracyLow)}] | ${pct(s.f1)} | ${pct(s.recall)} | ${num(s.inputPerVerdict)} (${num(s.cachedPerVerdict)}) / ${num(s.outputPerVerdict)} | ${s.costPer1k === null ? "unpriced" : `$${s.costPer1k.toFixed(2)}`} | ${s.settledByScreen === null ? "–" : pct(s.settledByScreen)} |`,
    );
  }

  const caseCounts = new Set(summaries.map((s) => s.cases + s.errors));
  if (caseCounts.size > 1)
    console.log("\nWarning: the runs covered different numbers of cases; compare like with like.");

  const result = recommend(summaries, maxDrop);
  if (!result) return;
  const { pick, best, by } = result;
  console.log(
    `\nRecommended: **${pick.config}**: cheapest by ${by === "cost" ? "USD" : "weighted tokens (input + 4x output)"} among configs within ${pct(maxDrop)} of the best fail F1 and accuracy (best: ${best.config}, F1 ${pct(best.f1)}).`,
  );
  if (pick.cases < 30)
    console.log(
      `Note: ${pick.cases} cases is a small sample; confirm on the held-out split with --repeats 3 before switching.`,
    );
}

main();
