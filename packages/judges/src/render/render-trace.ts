import { type Span, sha256Hex, type TraceDetail } from "@inspectra/core";
import { exceptionText, spanMetadata, toolName } from "./attributes";
import { headTail, normaliseWhitespace } from "./clip";
import { unpackPayload } from "./messages";
import { type OrderedSpan, orderSpans } from "./order";

export const DEFAULT_BUDGET_CHARS = 100_000;
/** Attribute values are short facts; anything longer is clipped up front. */
const ATTR_MAX_CHARS = 300;
/** The least a clipped input/output keeps (head + tail) before the next stage kicks in. */
const MIN_KEEP_CHARS = 400;
const INDENT = "  ";
const CONTINUATION = "    ";

export type RenderStage = "full" | "clipped_text" | "clipped_llm_output" | "sampled" | "truncated";

export interface RenderStats {
  spanCount: number;
  /** Spans whose block is present in the text (fewer than spanCount only in a sampled view). */
  shownSpans: number;
  chars: number;
  stage: RenderStage;
  /** Inputs/outputs that lost their middle to the budget. */
  clippedFields: number;
  /** Inputs/outputs replaced by "(same as … of [k])". */
  collapsedDuplicates: number;
  view: TraceView;
  /** Inputs/outputs left out because the view doesn't need them. */
  hiddenFields: number;
}

export interface RenderedTrace {
  /** The full judge input, wrapped in the trace boundary. */
  text: string;
  /** [n] → spanId, to turn the judge's evidence back into span links. */
  spanIndex: Map<number, string>;
  /** [n] → the exact text shown for that span; evidence quotes are checked against it. */
  spanTexts: Map<number, string>;
  /** The nonce used in `<trace id=NONCE>`. */
  boundary: string;
  stats: RenderStats;
}

/**
 * How much of each step a judge is shown. Every view keeps every step's `[n]` header and its
 * status/exception lines, so step numbers and citations mean the same thing in every view; the
 * narrower views drop the inputs and outputs a judge does not need.
 *
 * - `full`: everything (reasoning, safety, instruction following, custom judges).
 * - `outcome`: the request and final answer, plus tool calls and results (task completion).
 * - `grounding`: the request and final answer, plus tool/retriever results the answer can be
 *   checked against (hallucination).
 * - `tools`: tool calls in full, plus a short excerpt of each LLM step's decision (tool use).
 */
export const TRACE_VIEWS = ["full", "outcome", "grounding", "tools"] as const;
export type TraceView = (typeof TRACE_VIEWS)[number];

export interface RenderOptions {
  budgetChars?: number;
  /** Defaults to `full`. */
  view?: TraceView;
  /** Overrides the derived nonce; tests only. */
  boundary?: string;
}

type FieldKind = "meta" | "text" | "llm_output";

interface Field {
  label: string;
  text: string;
  kind: FieldKind;
}

interface Block {
  n: number;
  spanId: string;
  isError: boolean;
  header: string;
  fields: Field[];
}

interface Caps {
  text: number;
  llmOutput: number;
}

/**
 * Derives the boundary nonce from the trace id. Deterministic so every judge of the same
 * trace sends a byte-identical trace prefix (prompt caching); unguessable from inside the
 * trace content, so the agent's text cannot forge a closing tag.
 */
export function traceBoundary(traceId: string): string {
  return sha256Hex(`inspectra:trace-boundary:${traceId}`).slice(0, 12);
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes every occurrence of the boundary tags, repeating until none can re-form. */
function boundaryStripper(nonce: string): (s: string) => string {
  const pattern = new RegExp(
    `<\\s*/?\\s*trace\\s+id\\s*=\\s*["']?${escapeRegex(nonce)}["']?\\s*>`,
    "gi",
  );
  return (s) => {
    let prev: string;
    let out = s;
    do {
      prev = out;
      out = out.replace(pattern, "");
    } while (out !== prev);
    return out;
  };
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

const formatTokens = (input: number | null, output: number | null) =>
  input === null && output === null ? null : `tokens ${input ?? 0}→${output ?? 0}`;

const formatCost = (cost: number | null) => (cost && cost > 0 ? `$${cost.toFixed(4)}` : null);

function spanHeader(o: OrderedSpan, clean: (s: string) => string): string {
  const s = o.span;
  return [
    `[${o.n}] ${clean(s.name)}`,
    s.kind.toUpperCase(),
    s.model ? clean(s.model) : null,
    s.status.toUpperCase(),
    formatDuration(s.durationMs),
    formatTokens(s.inputTokens, s.outputTokens),
    formatCost(s.cost),
    o.parentN !== null ? `parent [${o.parentN}]` : null,
  ]
    .filter((p): p is string => p !== null)
    .join(" · ");
}

interface Payloads {
  input: string | null;
  output: string | null;
}

/** Unpacked, boundary-stripped input/output per span, keyed by spanId. */
function payloadsOf(ordered: OrderedSpan[], clean: (s: string) => string): Map<string, Payloads> {
  const unpack = (raw: string | null) => (raw ? clean(unpackPayload(raw).text) : null);
  return new Map(
    ordered.map((o) => [
      o.span.spanId,
      { input: unpack(o.span.input), output: unpack(o.span.output) },
    ]),
  );
}

/** What a view shows of one step. `excerpt` shows the side as a short head/tail excerpt. */
interface Shown {
  input: "full" | "excerpt" | false;
  output: "full" | "excerpt" | false;
  /** Attribute metadata (not status/exception, which every view keeps). */
  metadata: boolean;
}

const SHOW_ALL: Shown = { input: "full", output: "full", metadata: true };
const SHOW_HEADER: Shown = { input: false, output: false, metadata: false };

/**
 * The step whose output is the agent's final answer: the root's output, or, when the root
 * recorded none, the last LLM step (the same rule the judge prompts state).
 */
function finalAnswerStep(ordered: OrderedSpan[], payloads: Map<string, Payloads>): number | null {
  const root = ordered.find((o) => o.parentN === null);
  if (root && payloads.get(root.span.spanId)?.output) return root.n;
  const llm = ordered.filter((o) => o.span.kind === "llm" && payloads.get(o.span.spanId)?.output);
  return llm.at(-1)?.n ?? root?.n ?? null;
}

function viewPolicy(
  view: TraceView,
  ordered: OrderedSpan[],
  payloads: Map<string, Payloads>,
): (o: OrderedSpan) => Shown {
  if (view === "full") return () => SHOW_ALL;
  const finalN = finalAnswerStep(ordered, payloads);
  return (o) => {
    const kind = o.span.kind;
    if (o.parentN === null) return SHOW_ALL;
    if (o.n === finalN) return { input: false, output: "full", metadata: false };
    if (kind === "tool" || kind === "retriever")
      return view === "grounding"
        ? { input: "excerpt", output: "full", metadata: false }
        : { input: "full", output: "full", metadata: false };
    // The tool-use judge needs to see what each model step decided before it called a tool.
    if (kind === "llm" && view === "tools")
      return { input: false, output: "excerpt", metadata: false };
    return SHOW_HEADER;
  };
}

/**
 * Finds a direct child that shows the same input (or output) in full, to avoid printing it
 * twice. A child that hides or shortens that side can't stand in for it.
 */
function duplicateChild(
  side: keyof Payloads,
  text: string,
  children: OrderedSpan[],
  payloads: Map<string, Payloads>,
  shownOf: (o: OrderedSpan) => Shown,
): number | null {
  const norm = normaliseWhitespace(text);
  if (!norm) return null;
  for (const c of children) {
    if (shownOf(c)[side] !== "full") continue;
    const other = payloads.get(c.span.spanId)?.[side];
    if (other && normaliseWhitespace(other) === norm) return c.n;
  }
  return null;
}

function buildBlocks(
  ordered: OrderedSpan[],
  clean: (s: string) => string,
  view: TraceView,
): { blocks: Block[]; collapsed: number; hidden: number } {
  const payloads = payloadsOf(ordered, clean);
  const shownOf = viewPolicy(view, ordered, payloads);
  let hidden = 0;
  const children = new Map<number, OrderedSpan[]>();
  for (const o of ordered)
    if (o.parentN !== null) children.set(o.parentN, [...(children.get(o.parentN) ?? []), o]);
  const metadataOf = new Map(ordered.map((o) => [o.n, spanMetadata(o.span)]));
  let collapsed = 0;

  const blocks = ordered.map((o): Block => {
    const s: Span = o.span;
    const shown = shownOf(o);
    const fields: Field[] = [];
    const meta = (label: string, text: string) =>
      fields.push({ label, text: headTail(clean(text), ATTR_MAX_CHARS), kind: "meta" });

    if (s.statusMessage) meta("status", s.statusMessage);
    const exception = exceptionText(s);
    if (exception) meta("exception", exception);
    const tool = toolName(s);
    if (tool && tool !== s.name) meta("tool", tool);

    const own = payloads.get(s.spanId);
    if (shown.metadata) {
      const printed = new Set(
        [own?.input, own?.output].flatMap((t) => (t ? [normaliseWhitespace(t)] : [])),
      );
      // Metadata usually propagates from parent to child; repeat it only when it changes.
      const parentMeta = o.parentN !== null ? metadataOf.get(o.parentN) : undefined;
      for (const [key, value] of metadataOf.get(o.n) ?? []) {
        if (parentMeta?.get(key) === value) continue;
        if (printed.has(normaliseWhitespace(value))) continue;
        meta(key, value);
      }
    }

    const kids = children.get(o.n) ?? [];
    for (const side of ["input", "output"] as const) {
      const text = own?.[side];
      if (!text) continue;
      if (shown[side] === false) {
        hidden++;
        continue;
      }
      if (shown[side] === "excerpt") {
        meta(side, text);
        continue;
      }
      const dup = duplicateChild(side, text, kids, payloads, shownOf);
      if (dup !== null) {
        collapsed++;
        fields.push({ label: side, text: `(same as ${side} of [${dup}])`, kind: "meta" });
        continue;
      }
      const kind: FieldKind = side === "output" && s.kind === "llm" ? "llm_output" : "text";
      fields.push({ label: side, text, kind });
    }
    return {
      n: o.n,
      spanId: s.spanId,
      isError: s.status === "error",
      header: spanHeader(o, clean),
      fields,
    };
  });
  return { blocks, collapsed, hidden };
}

function renderField(f: Field, caps: Caps): { text: string; clipped: boolean } {
  const cap =
    f.kind === "text"
      ? caps.text
      : f.kind === "llm_output"
        ? caps.llmOutput
        : Number.POSITIVE_INFINITY;
  const body = f.text.length > cap ? headTail(f.text, cap) : f.text;
  const lines = body.split("\n");
  const first = lines.shift() ?? "";
  const rest = lines.map((l) => `${CONTINUATION}${l}`);
  // A field that starts with a line break (or is multi-line chat) reads better starting on its own line.
  const head =
    first === "" && rest.length > 0 ? `${INDENT}${f.label}:` : `${INDENT}${f.label}: ${first}`;
  return { text: [head, ...rest].join("\n"), clipped: body !== f.text };
}

function renderBlock(b: Block, caps: Caps): { text: string; clipped: number } {
  let clipped = 0;
  const lines = [b.header];
  for (const f of b.fields) {
    const r = renderField(f, caps);
    if (r.clipped) clipped++;
    lines.push(r.text);
  }
  return { text: lines.join("\n"), clipped };
}

function traceHeader(trace: TraceDetail, clean: (s: string) => string): string {
  const duration = trace.endTime.getTime() - trace.startTime.getTime();
  return [
    `trace: ${clean(trace.name ?? trace.traceId)}`,
    trace.status.toUpperCase(),
    `${trace.spans.length} spans`,
    formatTokens(trace.inputTokens, trace.outputTokens),
    formatCost(trace.totalCost),
    formatDuration(Math.max(0, duration)),
  ]
    .filter((p): p is string => p !== null)
    .join(" · ");
}

/** Largest cap in [lo, hi] for which `fits(cap)` holds, or null when even `lo` does not fit. */
function largestFittingCap(lo: number, hi: number, fits: (cap: number) => boolean): number | null {
  if (!fits(lo)) return null;
  let good = lo;
  let bad = hi + 1;
  while (bad - good > 1) {
    const mid = Math.floor((good + bad) / 2);
    if (fits(mid)) good = mid;
    else bad = mid;
  }
  return good;
}

/** Indices in an order that spreads them evenly: ends first, then repeated midpoints. */
function spreadOrder(count: number): number[] {
  const out: number[] = [];
  const queue: [number, number][] = [[0, count - 1]];
  const seen = new Set<number>();
  const push = (i: number) => {
    if (i >= 0 && i < count && !seen.has(i)) {
      seen.add(i);
      out.push(i);
    }
  };
  push(0);
  push(count - 1);
  while (queue.length > 0) {
    const [lo, hi] = queue.shift() as [number, number];
    if (hi - lo < 2) continue;
    const mid = Math.floor((lo + hi) / 2);
    push(mid);
    queue.push([lo, mid], [mid, hi]);
  }
  for (let i = 0; i < count; i++) push(i);
  return out;
}

const omittedMarker = (from: number, to: number) =>
  `…[sampled view: ${from === to ? `span [${from}]` : `spans [${from}]–[${to}]`} omitted to fit the budget]…`;

/** Lines of the sampled view: kept blocks, with a marker in place of every omitted run. */
function sampledParts(texts: string[], blocks: Block[], keep: Set<number>): string[] {
  const out: string[] = [];
  let runStart: number | null = null;
  blocks.forEach((b, i) => {
    if (keep.has(i)) {
      if (runStart !== null) out.push(omittedMarker(runStart, b.n - 1));
      runStart = null;
      out.push(texts[i] ?? "");
    } else if (runStart === null) runStart = b.n;
  });
  const last = blocks.at(-1);
  if (runStart !== null && last) out.push(omittedMarker(runStart, last.n));
  return out;
}

const joinSampled = (texts: string[], blocks: Block[], keep: Set<number>) =>
  sampledParts(texts, blocks, keep).join("\n");

/** Length of joinSampled without building the string; the sampling loop calls it per span. */
function sampledLength(texts: string[], blocks: Block[], keep: Set<number>): number {
  const parts = sampledParts(
    texts.map(() => ""),
    blocks,
    keep,
  );
  let size = Math.max(0, parts.length - 1);
  for (const p of parts) size += p.length;
  for (const i of keep) size += texts[i]?.length ?? 0;
  return size;
}

/**
 * Renders a trace as the numbered text an LLM judge reads (format: TRACE_FORMAT_NOTE).
 *
 * Fitting the budget is staged so the least informative text goes first: clip
 * non-LLM inputs/outputs to head + tail, then LLM outputs too, then keep only a
 * sampled set of spans (first, last, errors, then evenly spread). Every cut leaves a
 * marker, so the judge can tell a monitoring cut from the agent's own truncation.
 */
export function renderTrace(trace: TraceDetail, options: RenderOptions = {}): RenderedTrace {
  const budget = options.budgetChars ?? DEFAULT_BUDGET_CHARS;
  const nonce = options.boundary ?? traceBoundary(trace.traceId);
  const clean = boundaryStripper(nonce);
  const open = `<trace id=${nonce}>`;
  const close = `</trace id=${nonce}>`;

  const ordered = orderSpans(trace.spans);
  const view = options.view ?? "full";
  const { blocks, collapsed, hidden } = buildBlocks(ordered, clean, view);
  const header = traceHeader(trace, clean);
  const fixed = open.length + header.length + close.length + 3; // three joining newlines
  const blockBudget = budget - fixed;

  const renderAll = (caps: Caps) => blocks.map((b) => renderBlock(b, caps));
  const sizeOf = (rendered: { text: string }[]) =>
    rendered.reduce((sum, r) => sum + r.text.length, 0) + Math.max(0, rendered.length - 1);

  const maxLen = Math.max(
    MIN_KEEP_CHARS,
    ...blocks.flatMap((b) => b.fields.map((f) => f.text.length)),
  );
  const fitsWith = (caps: Caps) => sizeOf(renderAll(caps)) <= blockBudget;
  const INF = Number.POSITIVE_INFINITY;

  let stage: RenderStage = "full";
  let caps: Caps = { text: INF, llmOutput: INF };
  if (!fitsWith(caps)) {
    const textCap = largestFittingCap(MIN_KEEP_CHARS, maxLen, (c) =>
      fitsWith({ text: c, llmOutput: INF }),
    );
    if (textCap !== null) {
      stage = "clipped_text";
      caps = { text: textCap, llmOutput: INF };
    } else {
      const llmCap = largestFittingCap(MIN_KEEP_CHARS, maxLen, (c) =>
        fitsWith({ text: MIN_KEEP_CHARS, llmOutput: c }),
      );
      stage = llmCap !== null ? "clipped_llm_output" : "sampled";
      caps = { text: MIN_KEEP_CHARS, llmOutput: llmCap ?? MIN_KEEP_CHARS };
    }
  }

  const rendered = renderAll(caps);
  const texts = rendered.map((r) => r.text);
  let keep = new Set(blocks.map((_, i) => i));
  let body = texts.join("\n");

  if (stage === "sampled") {
    // Errors are what judges look for most often, so they outrank evenly spread spans.
    const errorIdx = blocks.flatMap((b, i) => (b.isError ? [i] : []));
    const spread = spreadOrder(blocks.length);
    const priority = [...spread.slice(0, 2), ...errorIdx, ...spread.slice(2)];
    keep = new Set();
    for (const i of priority) {
      if (keep.has(i)) continue;
      keep.add(i);
      if (sampledLength(texts, blocks, keep) > blockBudget) keep.delete(i);
    }
    body = joinSampled(texts, blocks, keep);
    if (keep.size === 0 || body.length > blockBudget) {
      // Even one span does not fit: hard-cut the text itself, still with a marker.
      stage = "truncated";
      if (keep.size === 0 && blocks.length > 0) keep = new Set([0]);
      body = headTail(joinSampled(texts, blocks, keep), Math.max(0, blockBudget - 40));
    }
  }

  const spanIndex = new Map(blocks.map((b) => [b.n, b.spanId]));
  const spanTexts = new Map(blocks.map((b, i) => [b.n, keep.has(i) ? (texts[i] ?? "") : ""]));
  const text = [open, header, clean(body), close].join("\n");
  return {
    text,
    spanIndex,
    spanTexts,
    boundary: nonce,
    stats: {
      spanCount: blocks.length,
      shownSpans: keep.size,
      chars: text.length,
      stage,
      clippedFields: rendered.reduce((sum, r, i) => sum + (keep.has(i) ? r.clipped : 0), 0),
      collapsedDuplicates: collapsed,
      view,
      hiddenFields: hidden,
    },
  };
}
