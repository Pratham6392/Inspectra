import { NotFoundError } from "@inspectra/core";
import {
  type CompareChange,
  type CompareRow,
  compareRuns,
  DEFAULT_MIN_DISCORDANT,
  getDataset,
  itemsAtVersion,
  type MetricDelta,
  type RunComparison,
} from "@inspectra/evals";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Badge,
  EmptyState,
  PageHeader,
  Panel,
  PanelHeader,
  Stat,
  TextLink,
  type Tone,
} from "@/components/ui";
import { formatCost, formatDuration } from "@/lib/format";
import { formatPValue, formatRate, formatRateDelta, previewValue } from "@/lib/format-eval";
import { db } from "@/server/db";
import { requireProject } from "@/server/session";

const FILTERS = ["all", "regressed", "improved", "unchanged"] as const;
type Filter = (typeof FILTERS)[number];

const CHANGE: Record<CompareChange, { label: string; tone: Tone }> = {
  regressed: { label: "regressed", tone: "danger" },
  improved: { label: "improved", tone: "ok" },
  unchanged_pass: { label: "unchanged (pass)", tone: "neutral" },
  unchanged_fail: { label: "unchanged (fail)", tone: "neutral" },
  unpaired: { label: "unpaired", tone: "warn" },
};

const matches = (filter: Filter, change: CompareChange) =>
  filter === "all" ||
  change === filter ||
  (filter === "unchanged" && (change === "unchanged_pass" || change === "unchanged_fail"));

export default async function ComparePage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ baseline?: string; candidate?: string; filter?: string }>;
}) {
  const { projectId } = await params;
  const { baseline, candidate, filter: rawFilter } = await searchParams;
  const { scope } = await requireProject(projectId);
  const back = (
    <div className="mb-2 text-sm">
      <TextLink href={`/projects/${projectId}/evals`}>← Evals</TextLink>
    </div>
  );
  if (!baseline || !candidate || baseline === candidate)
    return (
      <>
        {back}
        <EmptyState title="Pick two different runs">
          Choose a baseline and a candidate on the Evals page.
        </EmptyState>
      </>
    );

  let cmp: RunComparison;
  try {
    cmp = await compareRuns(db, scope, baseline, candidate);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const filter: Filter = FILTERS.includes(rawFilter as Filter) ? (rawFilter as Filter) : "all";
  const dataset = await getDataset(db, scope, cmp.candidate.datasetId);
  const items = await itemsAtVersion(
    db,
    scope,
    cmp.candidate.datasetId,
    cmp.candidate.datasetVersion,
  );
  const inputOf = new Map(items.map((i) => [i.id, i.input]));
  const rows = cmp.rows.filter((r) => matches(filter, r.change));
  const query = (f: Filter) =>
    `?baseline=${encodeURIComponent(baseline)}&candidate=${encodeURIComponent(candidate)}&filter=${f}`;
  const runHref = (id: string) => `/projects/${projectId}/evals/${id}`;
  const m = cmp.mcnemar;

  return (
    <>
      {back}
      <PageHeader
        title="Compare runs"
        description={`${dataset?.name ?? "(deleted dataset)"}: baseline ${cmp.baseline.name} vs candidate ${cmp.candidate.name}`}
      />
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <TextLink href={runHref(cmp.baseline.id)}>Baseline: {cmp.baseline.name}</TextLink>
        <span className="text-muted">→</span>
        <TextLink href={runHref(cmp.candidate.id)}>Candidate: {cmp.candidate.name}</TextLink>
      </div>

      {cmp.warnings.length > 0 && (
        <div className="mb-4 space-y-1">
          {cmp.warnings.map((w) => (
            <p
              key={w}
              className={`rounded-md px-3 py-2 text-sm ${cmp.valid ? "bg-warn-soft text-warn" : "bg-danger-soft text-danger"}`}
            >
              {w}
            </p>
          ))}
        </div>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <DeltaCard label="Pass rate" d={cmp.deltas.pass_rate} kind="rate" />
        <DeltaCard label="pass@k" d={cmp.deltas.pass_at_k} kind="rate" />
        <DeltaCard label="pass^k" d={cmp.deltas.pass_pow_k} kind="rate" />
        <DeltaCard label="Avg latency" d={cmp.deltas.avg_latency_ms} kind="latency" />
        <DeltaCard label="Total cost" d={cmp.deltas.total_cost_usd} kind="cost" />
      </div>

      <Panel className="mb-6">
        <PanelHeader>Is the change real? (McNemar exact test)</PanelHeader>
        <div className="space-y-3 px-4 py-3 text-sm">
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Stat label="Regressed">
              <span className="font-mono text-danger">{m.regressed}</span>
            </Stat>
            <Stat label="Improved">
              <span className="font-mono text-ok">{m.improved}</span>
            </Stat>
            <Stat label="Unchanged">
              <span className="font-mono">{m.unchangedPass + m.unchangedFail}</span>
            </Stat>
            <Stat label="Paired items">
              <span className="font-mono">{m.n}</span>
            </Stat>
            <Stat label="p-value">
              <span className="font-mono">{formatPValue(m.pValue)}</span>
            </Stat>
            <Stat label="Verdict">
              {m.discordant < DEFAULT_MIN_DISCORDANT ? (
                <Badge tone="warn">too few discordant cases</Badge>
              ) : m.isSignificant ? (
                <Badge tone={m.regressed > m.improved ? "danger" : "ok"}>
                  significant {m.regressed > m.improved ? "regression" : "improvement"}
                </Badge>
              ) : (
                <Badge tone="neutral">not significant</Badge>
              )}
            </Stat>
          </div>
          {m.discordant < DEFAULT_MIN_DISCORDANT && (
            <p className="rounded-md bg-warn-soft px-3 py-2 text-warn">
              Too few discordant cases to tell from noise: only{" "}
              <span className="font-mono">{m.discordant}</span> item(s) changed outcome, and at
              least <span className="font-mono">{DEFAULT_MIN_DISCORDANT}</span> are needed before
              any split can be significant. Add items or trials.
            </p>
          )}
          <p className="text-muted">{m.note}</p>
        </div>
      </Panel>

      <div className="mb-3 flex flex-wrap items-center gap-1">
        {FILTERS.map((f) => (
          <Link
            key={f}
            href={query(f)}
            scroll={false}
            className={`rounded-md px-3 py-1.5 text-sm capitalize ${
              f === filter
                ? "bg-accent-soft font-medium text-accent"
                : "text-muted hover:bg-glass-strong"
            }`}
          >
            {f}
          </Link>
        ))}
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No items match this filter" />
      ) : (
        <Panel className="divide-y divide-line">
          {rows.map((r) => (
            <DiffRow
              key={r.datasetItemId}
              row={r}
              input={inputOf.get(r.datasetItemId)}
              projectId={projectId}
            />
          ))}
        </Panel>
      )}
    </>
  );
}

function DeltaCard({
  label,
  d,
  kind,
}: {
  label: string;
  d: MetricDelta;
  kind: "rate" | "latency" | "cost";
}) {
  const fmt = (v: number | null) =>
    v === null
      ? "n/a"
      : kind === "rate"
        ? formatRate(v)
        : kind === "latency"
          ? formatDuration(Math.round(v))
          : formatCost(v);
  // Higher is better for rates; lower is better for latency and cost.
  const better =
    d.delta === null || d.delta === 0 ? null : kind === "rate" ? d.delta > 0 : d.delta < 0;
  const deltaText =
    d.delta === null
      ? "n/a"
      : kind === "rate"
        ? formatRateDelta(d.delta)
        : `${d.delta > 0 ? "+" : d.delta < 0 ? "-" : ""}${fmt(Math.abs(d.delta))}`;
  return (
    <Panel className="px-4 py-3">
      <div className="text-xs tracking-wide text-muted uppercase">{label}</div>
      <div className="mt-1 font-mono text-lg">{fmt(d.candidate)}</div>
      <div className="mt-0.5 flex items-center gap-2 text-xs">
        <span
          className={`font-mono ${better === null ? "text-muted" : better ? "text-ok" : "text-danger"}`}
        >
          {deltaText}
        </span>
        <span className="text-muted">
          from <span className="font-mono">{fmt(d.baseline)}</span>
        </span>
      </div>
    </Panel>
  );
}

function DiffRow({
  row,
  input,
  projectId,
}: {
  row: CompareRow;
  input: unknown;
  projectId: string;
}) {
  const meta = CHANGE[row.change];
  const traceLink = (id: string, side: string) => (
    <TextLink key={id} href={`/projects/${projectId}/traces/${id}`} className="font-mono text-xs">
      {side} {id.slice(0, 12)}
    </TextLink>
  );
  const verdict = (v: boolean | null) => (v === null ? "n/a" : v ? "pass" : "fail");
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
      <Badge tone={meta.tone}>{meta.label}</Badge>
      <span className="font-mono text-xs text-muted">
        {verdict(row.baselinePassed)} → {verdict(row.candidatePassed)}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs">
        {input === undefined ? row.datasetItemId : previewValue(input)}
      </span>
      <span className="flex flex-wrap gap-2">
        {row.baselineTraceIds.slice(0, 3).map((id) => traceLink(id, "base"))}
        {row.candidateTraceIds.slice(0, 3).map((id) => traceLink(id, "cand"))}
      </span>
    </div>
  );
}
