import type { Span } from "@inspectra/core";
import {
  listAnnotationsForTrace,
  listDatasets,
  parseRecordedMessages,
  rootInput,
} from "@inspectra/evals";
import { listFindingsForTrace, orderSpans } from "@inspectra/judges";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AnnotationControl, FindingAgreement } from "@/components/annotation-control";
import { CitedText } from "@/components/cited-text";
import { ReplayPanel } from "@/components/replay-panel";
import { SaveToDataset } from "@/components/save-to-dataset";
import {
  Badge,
  CodeBlock,
  KindBadge,
  kindFillClass,
  PageHeader,
  Panel,
  PanelHeader,
  SeverityBadge,
  Stat,
  StatusBadge,
  TextLink,
} from "@/components/ui";
import { toEditorText } from "@/lib/form-state";
import { formatCost, formatDuration, formatTokens, prettyText } from "@/lib/format";
import { db, traceStore } from "@/server/db";
import { replaySpanAction, saveTraceToDatasetAction } from "@/server/eval-actions";
import { getLlm } from "@/server/llm";
import { requireProject } from "@/server/session";

interface Row {
  span: Span;
  /** The step number judges cite as [n]. */
  n: number;
  depth: number;
}

/**
 * Steps in the exact order and numbering the judges saw (`orderSpans`, the same function the
 * trace renderer uses), so a citation like [3] in a judge's reason points at step 3 here.
 */
function toRows(spans: Span[]): Row[] {
  const depthOf = new Map<number, number>();
  return orderSpans(spans).map(({ span, n, parentN }) => {
    const depth = parentN === null ? 0 : (depthOf.get(parentN) ?? 0) + 1;
    depthOf.set(n, depth);
    return { span, n, depth };
  });
}

/**
 * Maps a finding's cited numbers to spans. Evidence stores the span id the judge actually
 * cited, which wins if spans arrived after judging and shifted the numbering.
 */
function citationResolver(
  rows: Row[],
  evidence: readonly { n: number; spanId: string }[],
  hrefForSpan: (spanId: string) => string,
) {
  const spanIds = new Set(rows.map((r) => r.span.spanId));
  const byNumber = new Map(rows.map((r) => [r.n, r.span.spanId]));
  for (const e of evidence) if (spanIds.has(e.spanId)) byNumber.set(e.n, e.spanId);
  return (n: number) => {
    const spanId = byNumber.get(n);
    return spanId ? hrefForSpan(spanId) : null;
  };
}

export default async function TraceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; traceId: string }>;
  searchParams: Promise<{ span?: string }>;
}) {
  const { projectId, traceId } = await params;
  const { span: selectedId } = await searchParams;
  const { scope } = await requireProject(projectId);

  const [trace, findings, annotations, datasets] = await Promise.all([
    traceStore.getTrace(scope, traceId),
    listFindingsForTrace(db, scope, traceId),
    listAnnotationsForTrace(db, scope, traceId),
    listDatasets(db, scope),
  ]);
  if (!trace) notFound();
  const overall = annotations.find((a) => a.judgeId === null) ?? null;
  const humanFailedFor = (judgeId: string) =>
    annotations.find((a) => a.judgeId === judgeId)?.failed ?? null;

  const rows = toRows(trace.spans);
  const selectedRow = rows.find((r) => r.span.spanId === selectedId) ?? rows[0];
  const selected = selectedRow?.span;
  const traceStart = trace.startTime.getTime();
  const traceDuration = Math.max(1, trace.endTime.getTime() - traceStart);
  const base = `/projects/${projectId}/traces/${traceId}`;
  const hrefForSpan = (spanId: string) => `${base}?span=${spanId}`;

  return (
    <>
      <div className="mb-2 text-sm">
        <TextLink href={`/projects/${projectId}/traces`}>← Traces</TextLink>
      </div>
      <PageHeader title={trace.name ?? "(unnamed trace)"} description={`Trace ${trace.traceId}`} />

      <div className="mb-6 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <Stat label="Status">
          <StatusBadge status={trace.status} />
        </Stat>
        <Stat label="Duration">{formatDuration(traceDuration)}</Stat>
        <Stat label="Steps">{trace.spanCount}</Stat>
        <Stat label="Tokens">{formatTokens(trace.inputTokens + trace.outputTokens)}</Stat>
        <Stat label="Cost">{formatCost(trace.totalCost)}</Stat>
        {trace.sessionId && <Stat label="Session">{trace.sessionId}</Stat>}
        {trace.userId && <Stat label="User">{trace.userId}</Stat>}
      </div>

      <Panel className="mb-6">
        <PanelHeader>Your verdict</PanelHeader>
        <div className="space-y-3 px-4 py-3">
          <AnnotationControl
            projectId={projectId}
            traceId={traceId}
            existing={overall ? { failed: overall.failed, note: overall.note } : null}
          />
          <SaveToDataset
            datasets={datasets.map((d) => ({ id: d.id, name: d.name }))}
            defaultInput={toEditorText(rootInput(trace))}
            action={saveTraceToDatasetAction.bind(null, projectId, traceId)}
          />
        </div>
      </Panel>

      {findings.length > 0 && (
        <Panel className="mb-6 divide-y divide-line">
          {findings.map(({ finding, judgeName }) => (
            <div key={finding.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
              <Badge tone={VERDICT_BADGE[finding.verdict]?.tone ?? "neutral"}>
                {VERDICT_BADGE[finding.verdict]?.label ?? finding.verdict}
              </Badge>
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  <TextLink href={`/projects/${projectId}/judges/${finding.judgeId}`}>
                    {judgeName}
                  </TextLink>
                  {finding.failed && finding.summary ? `: ${finding.summary}` : ""}
                </div>
                <p className="mt-0.5 text-muted">
                  {finding.reason ? (
                    <CitedText
                      text={finding.reason}
                      hrefFor={citationResolver(rows, finding.evidence, hrefForSpan)}
                    />
                  ) : (
                    finding.error
                  )}
                </p>
              </div>
              {finding.failed && <SeverityBadge severity={finding.severity} />}
              {finding.verdict !== "error" && (
                <FindingAgreement
                  projectId={projectId}
                  traceId={traceId}
                  judgeId={finding.judgeId}
                  judgeFailed={finding.failed}
                  humanFailed={humanFailedFor(finding.judgeId)}
                />
              )}
            </div>
          ))}
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel className="overflow-hidden">
          <PanelHeader>Steps</PanelHeader>
          <ul>
            {rows.map(({ span, n, depth }) => {
              const left = ((span.startTime.getTime() - traceStart) / traceDuration) * 100;
              const width = Math.max(1, (span.durationMs / traceDuration) * 100);
              const active = span.spanId === selected?.spanId;
              return (
                <li key={span.spanId}>
                  <Link
                    href={hrefForSpan(span.spanId)}
                    scroll={false}
                    className={`block px-4 py-2 ${active ? "bg-accent-soft" : "hover:bg-glass-strong"}`}
                  >
                    <div className="flex items-center gap-2" style={{ paddingLeft: depth * 16 }}>
                      <span
                        className="w-7 shrink-0 text-right font-mono text-xs text-muted"
                        title={`Step ${n}: judges cite this as [${n}]`}
                      >
                        [{n}]
                      </span>
                      <KindBadge kind={span.kind} />
                      <span className="min-w-0 flex-1 truncate text-sm">{span.name}</span>
                      {span.status === "error" && (
                        <span className="text-xs text-danger">error</span>
                      )}
                      <span className="text-xs text-muted">{formatDuration(span.durationMs)}</span>
                    </div>
                    {/* Timing bar: where this step sits within the whole run. */}
                    <div
                      className="mt-1.5 h-1 rounded-md bg-line"
                      style={{ marginLeft: depth * 16 + 36 }}
                    >
                      <div
                        className={`h-1 rounded-md ${kindFillClass(span.kind)}`}
                        style={{ marginLeft: `${left}%`, width: `${width}%` }}
                      />
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Panel>

        {selectedRow && (
          <SpanDetail
            span={selectedRow.span}
            n={selectedRow.n}
            projectId={projectId}
            traceId={traceId}
          />
        )}
      </div>
    </>
  );
}

function SpanDetail({
  span,
  n,
  projectId,
  traceId,
}: {
  span: Span;
  n: number;
  projectId: string;
  traceId: string;
}) {
  const attributes = Object.entries(span.attributes);
  return (
    <Panel className="min-w-0 lg:sticky lg:top-4 lg:self-start">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <span className="font-mono text-xs text-muted">[{n}]</span>
        <KindBadge kind={span.kind} />
        <span className="min-w-0 flex-1 truncate font-medium">{span.name}</span>
        <StatusBadge status={span.status} />
      </div>
      <div className="space-y-4 px-4 py-4 text-sm">
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Stat label="Duration">{formatDuration(span.durationMs)}</Stat>
          {span.model && <Stat label="Model">{span.model}</Stat>}
          {(span.inputTokens || span.outputTokens) && (
            <Stat label="Tokens">
              {formatTokens(span.inputTokens)} in / {formatTokens(span.outputTokens)} out
            </Stat>
          )}
          {span.cost !== null && <Stat label="Cost">{formatCost(span.cost)}</Stat>}
        </div>
        {span.statusMessage && (
          <p className="rounded-md bg-danger-soft px-3 py-2 text-danger">{span.statusMessage}</p>
        )}
        {span.kind === "llm" && <SpanReplay span={span} projectId={projectId} traceId={traceId} />}
        <IoBlock label="Input" value={span.input} />
        <IoBlock label="Output" value={span.output} />
        {attributes.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs font-medium tracking-wide text-muted uppercase">
              Attributes ({attributes.length})
            </summary>
            <CodeBlock className="mt-2 max-h-80">
              {JSON.stringify(span.attributes, null, 2)}
            </CodeBlock>
          </details>
        )}
      </div>
    </Panel>
  );
}

function SpanReplay({
  span,
  projectId,
  traceId,
}: {
  span: Span;
  projectId: string;
  traceId: string;
}) {
  const setup = getLlm();
  const recorded = parseRecordedMessages(span.input);
  return (
    <ReplayPanel
      recorded={recorded}
      originalOutput={span.output}
      recordedModel={span.model}
      models={setup.llm ? setup.llm.listModels() : []}
      disabledReason={setup.llm ? null : setup.reason}
      replay={replaySpanAction.bind(null, projectId, traceId, span.spanId)}
    />
  );
}

function IoBlock({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-medium tracking-wide text-muted uppercase">{label}</div>
      <CodeBlock className="max-h-80 whitespace-pre-wrap break-words">
        {prettyText(value)}
      </CodeBlock>
    </div>
  );
}

/** Finding verdicts as badges; `error` means the judge could not run (not a grade). */
const VERDICT_BADGE: Record<string, { tone: "danger" | "ok" | "warn" | "neutral"; label: string }> =
  {
    fail: { tone: "danger", label: "failed" },
    pass: { tone: "ok", label: "passed" },
    error: { tone: "neutral", label: "judge error" },
  };
