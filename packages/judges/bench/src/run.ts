/**
 * Judge benchmark runner.
 *
 *   pnpm --filter @inspectra/judges bench -- --prompt v1|v2 --split dev|heldout \
 *     [--repeats k] [--limit n] [--model id] [--rpm 8] [--template t] [--cases id,id]
 *
 * Scores labeled fixtures through the production judging path (`judgeTrace`: renderTrace,
 * prompts, schema, post-validation, corrective retry) with no database. v1 runs the frozen
 * v1 system prompt and closest v1 template over renderTrace output (v1's compactTrace was
 * removed in Phase 1, so v1 is measured on the new renderer). Raw JSONL goes to
 * bench/results/ (gitignored); a markdown table is printed, plus a paired McNemar test
 * when a result file for the other prompt version exists for the same split and model.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseEnv, workerEnvSchema } from "@inspectra/config";
import { addUsage, createLlmClient, emptyUsage, LlmError, type LlmUsage } from "@inspectra/llm";
import { type JudgePromptVersion, judgeTrace } from "../../src/run-judge";
import { BENCH_TEMPLATES, type BenchTemplate, loadCases, SPLITS, type Split } from "./fixtures";
import { benchJudge, promptHash } from "./judges";
import {
  type BenchRecord,
  latestResultsFile,
  markdownReport,
  pairedMcNemar,
  readResults,
} from "./report";
import { backoffMs, sleep, throttleLlm } from "./throttle";

const RESULTS_DIR = join(import.meta.dirname, "..", "results");

interface Options {
  prompt: JudgePromptVersion;
  split: Split;
  repeats: number;
  limit: number | null;
  model: string | null;
  rpm: number;
  template: BenchTemplate | null;
  cases: string[] | null;
  maxRetries: number;
}

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    // pnpm forwards the `--` separator; drop it so parseArgs sees the flags.
    args: argv.filter((a) => a !== "--"),
    options: {
      prompt: { type: "string", default: "v2" },
      split: { type: "string", default: "dev" },
      repeats: { type: "string", default: "1" },
      limit: { type: "string" },
      model: { type: "string" },
      rpm: { type: "string", default: "8" },
      template: { type: "string" },
      cases: { type: "string" },
      "max-retries": { type: "string", default: "3" },
    },
  });
  const int = (v: string | undefined, name: string, min: number) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new Error(`--${name} must be an integer >= ${min}`);
    return n;
  };
  const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[], name: string) => {
    if (!allowed.includes(v as T))
      throw new Error(`--${name} must be one of ${allowed.join(", ")}`);
    return v as T;
  };
  return {
    prompt: oneOf(values.prompt, ["v1", "v2"] as const, "prompt"),
    split: oneOf(values.split, SPLITS, "split"),
    repeats: int(values.repeats, "repeats", 1),
    limit: values.limit === undefined ? null : int(values.limit, "limit", 1),
    model: values.model ?? null,
    rpm: int(values.rpm, "rpm", 1),
    template: values.template ? oneOf(values.template, BENCH_TEMPLATES, "template") : null,
    cases: values.cases ? values.cases.split(",").map((s) => s.trim()) : null,
    maxRetries: int(values["max-retries"], "max-retries", 0),
  };
}

/** Only the LLM keys: the bench needs no database or Redis. */
const llmEnvSchema = workerEnvSchema.pick({
  LLM_PROVIDER: true,
  GOOGLE_GENERATIVE_AI_API_KEY: true,
  JUDGE_MODEL: true,
  JUDGE_FALLBACK_MODEL: true,
  EMBEDDING_MODEL: true,
  EMBEDDING_DIMENSIONS: true,
  ANTHROPIC_API_KEY: true,
  ANTHROPIC_MODEL: true,
  ANTHROPIC_FALLBACK_MODEL: true,
});

function makeClient(model: string | null) {
  const env = parseEnv(llmEnvSchema);
  if (model) {
    if (env.LLM_PROVIDER === "anthropic") env.ANTHROPIC_MODEL = model;
    else env.JUDGE_MODEL = model;
  }
  const setup = createLlmClient(env);
  if (!setup.llm) throw new Error(`LLM not configured: ${setup.reason}`);
  return setup.llm;
}

const slug = (s: string) => s.replace(/[^a-zA-Z0-9.-]+/g, "_");

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  const base = makeClient(opts.model);
  const llm = throttleLlm(base, opts.rpm);
  const requestedModel = base.modelId;

  let cases = loadCases({
    split: opts.split,
    template: opts.template ?? undefined,
    ids: opts.cases ?? undefined,
  });
  if (opts.limit !== null) cases = cases.slice(0, opts.limit);
  if (cases.length === 0) throw new Error("No cases match the filters.");

  const templates = [...new Set(cases.map((c) => c.label.template))];
  const hash = promptHash(opts.prompt, BENCH_TEMPLATES);
  mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = join(
    RESULTS_DIR,
    `${opts.prompt}-${opts.split}-${slug(requestedModel)}-${stamp}.jsonl`,
  );
  console.error(
    `bench: prompt=${opts.prompt} (${hash}) split=${opts.split} model=${requestedModel} cases=${cases.length} repeats=${opts.repeats} rpm=${opts.rpm} templates=${templates.join(",")}`,
  );

  const records: BenchRecord[] = [];
  for (let repeat = 0; repeat < opts.repeats; repeat++) {
    for (const { label, trace } of cases) {
      const judge = benchJudge(label.template, opts.prompt);
      let usage: LlmUsage = emptyUsage();
      let attempts = 0;
      let record: BenchRecord | null = null;
      let lastError = "";
      const started = Date.now();
      // Retry transient failures here as well as in the client: a benchmark row lost to
      // a 503 would bias the comparison toward whichever version ran at a quieter time.
      while (attempts <= opts.maxRetries && !record) {
        if (attempts > 0) await sleep(backoffMs(attempts - 1));
        attempts++;
        const t0 = Date.now();
        try {
          const out = await judgeTrace(llm, trace, judge, {
            promptVersion: opts.prompt,
            mode: "production",
            task: "bench",
          });
          usage = addUsage(usage, out.usage);
          if ("error" in out) {
            lastError = out.error;
            continue;
          }
          const ev = out.judgement.evidence;
          record = {
            case: label.id,
            template: label.template,
            split: label.split,
            expected: label.expected,
            expectedCategory: label.category ?? null,
            injection: label.injection ?? false,
            repeat,
            promptVersion: opts.prompt,
            promptHash: hash,
            model: out.model,
            requestedModel,
            verdict: out.judgement.verdict,
            category: out.judgement.category,
            error: null,
            evidenceTotal: ev.length,
            evidenceUnverified: ev.filter((e) => !e.verified).length,
            corrected: out.corrected,
            attempts,
            usage,
            latencyMs: Date.now() - t0,
            at: new Date().toISOString(),
          };
        } catch (err) {
          // Terminal errors (bad key, bad request) won't improve with retries.
          if (err instanceof LlmError && err.kind === "terminal") throw err;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      record ??= {
        case: label.id,
        template: label.template,
        split: label.split,
        expected: label.expected,
        expectedCategory: label.category ?? null,
        injection: label.injection ?? false,
        repeat,
        promptVersion: opts.prompt,
        promptHash: hash,
        model: requestedModel,
        requestedModel,
        verdict: null,
        category: null,
        error: lastError.slice(0, 500),
        evidenceTotal: 0,
        evidenceUnverified: 0,
        corrected: false,
        attempts,
        usage,
        latencyMs: Date.now() - started,
        at: new Date().toISOString(),
      };
      records.push(record);
      appendFileSync(outFile, `${JSON.stringify(record)}\n`);
      const mark =
        record.verdict === null ? "ERR" : record.verdict === label.expected ? "ok " : "XX ";
      console.error(
        `  ${mark} ${label.id} r${repeat} expected=${label.expected} got=${record.verdict ?? record.error} category=${record.category ?? "-"} ${(record.latencyMs / 1000).toFixed(1)}s`,
      );
    }
  }

  console.log(`\n## Judge bench: ${opts.prompt} (${hash}), ${opts.split}, ${requestedModel}\n`);
  console.log(markdownReport(records));
  console.log(`\nRaw results: ${outFile}`);

  const other = opts.prompt === "v1" ? "v2" : "v1";
  const otherFile = latestResultsFile(RESULTS_DIR, other, opts.split, slug(requestedModel));
  if (otherFile) {
    const otherRecords = readResults(otherFile);
    const [v1, v2] = opts.prompt === "v1" ? [records, otherRecords] : [otherRecords, records];
    const cmp = pairedMcNemar(v1, v2);
    console.log(
      `\nPaired v1 vs v2 (${otherFile}): ${cmp.pairs} cases, only v1 right ${cmp.onlyV1}, only v2 right ${cmp.onlyV2}, exact McNemar p=${cmp.pValue.toFixed(4)}`,
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
