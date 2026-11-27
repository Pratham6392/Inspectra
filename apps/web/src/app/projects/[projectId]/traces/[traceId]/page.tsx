import type { Span } from "@inspectra/core";
import { listFindingsForTrace } from "@inspectra/judges";
import Link from "next/link";
import { notFound } from "next/navigation";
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
import { formatCost, formatDuration, formatTokens, prettyText } from "@/lib/format";
import { db, traceStore } from "@/server/db";
import { requireProject } from "@/server/session";

interface Row {
  span: Span;
  depth: number;
}

/** Depth-first order so the list reads as a tree. Orphans attach at the root. */
function toTree(spans: Span[]): Row[] {
  const ids = new Set(spans.map((s) => s.spanId));
  const children = new Map<string | null, Span[]>();
  for (const s of spans) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) ? s.parentSpanId : null;
    children.set(parent, [...(children.get(parent) ?? []), s]);
  }
  const rows: Row[] = [];
  const visit = (parent: string | null, depth: number) => {
    const list = (children.get(parent) ?? []).sort(
      (a, b) => a.startTime.getTime() - b.startTime.getTime(),
    );
    for (const s of list) {
      rows.push({ span: s, depth });
      visit(s.spanId, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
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

  const [trace, findings] = await Promise.all([
    traceStore.getTrace(scope, traceId),
    listFindingsForTrace(db, scope, traceId),
  ]);
  if (!trace) notFound();

  const rows = toTree(trace.spans);
  const selected = rows.find((r) => r.span.spanId === selectedId)?.span ?? rows[0]?.span;
  const traceStart = trace.startTime.getTime();
  const traceDuration = Math.max(1, trace.endTime.getTime() - traceStart);
  const base = `/projects/${projectId}/traces/${traceId}`;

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

      {findings.length > 0 && (
        <Panel className="mb-6 divide-y divide-line">
          {findings.map(({ finding, judgeName }) => (
            <div key={finding.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
              <Badge tone={finding.failed ? "danger" : "ok"}>
                {finding.failed ? "failed" : "passed"}
              </Badge>
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {judgeName}
                  {finding.failed && finding.summary ? `: ${finding.summary}` : ""}
                </div>
                <p className="mt-0.5 text-muted">{finding.reason}</p>
              </div>
              {finding.failed && <SeverityBadge severity={finding.severity} />}
            </div>
          ))}
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel className="overflow-hidden">
          <PanelHeader>Steps</PanelHeader>
          <ul>
            {rows.map(({ span, depth }) => {
              const left = ((span.startTime.getTime() - traceStart) / traceDuration) * 100;
              const width = Math.max(1, (span.durationMs / traceDuration) * 100);
              const active = span.spanId === selected?.spanId;
              return (
                <li key={span.spanId}>
                  <Link
                    href={`${base}?span=${span.spanId}`}
                    scroll={false}
                    className={`block px-4 py-2 ${active ? "bg-accent-soft" : "hover:bg-glass-strong"}`}
                  >
                    <div className="flex items-center gap-2" style={{ paddingLeft: depth * 16 }}>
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
                      style={{ marginLeft: depth * 16 }}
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

        {selected && <SpanDetail span={selected} />}
      </div>
    </>
  );
}

function SpanDetail({ span }: { span: Span }) {
  const attributes = Object.entries(span.attributes);
  return (
    <Panel className="min-w-0 lg:sticky lg:top-4 lg:self-start">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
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
