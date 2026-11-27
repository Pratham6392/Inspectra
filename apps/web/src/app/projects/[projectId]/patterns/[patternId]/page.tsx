import { listDatasets } from "@inspectra/evals";
import { getPatternWithHits } from "@inspectra/patterns";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PatternToDataset } from "@/components/pattern-to-dataset";
import { Button, PageHeader, Panel, PanelHeader, SeverityBadge, TextLink } from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { setPatternStatusAction } from "@/server/actions";
import { db } from "@/server/db";
import { savePatternToDatasetAction } from "@/server/eval-actions";
import { requireProject } from "@/server/session";

export default async function PatternDetailPage({
  params,
}: {
  params: Promise<{ projectId: string; patternId: string }>;
}) {
  const { projectId, patternId } = await params;
  const { scope } = await requireProject(projectId);
  const [pattern, datasets] = await Promise.all([
    getPatternWithHits(db, scope, patternId),
    listDatasets(db, scope),
  ]);
  if (!pattern) notFound();

  const setStatus = (status: "open" | "resolved" | "dismissed") =>
    setPatternStatusAction.bind(null, projectId, patternId, status);

  return (
    <>
      <div className="mb-2 text-sm">
        <TextLink href={`/projects/${projectId}/patterns`}>← Patterns</TextLink>
      </div>
      <PageHeader
        title={pattern.title}
        description={pattern.description}
        actions={
          <div className="flex gap-2">
            {pattern.status !== "resolved" && (
              <form action={setStatus("resolved")}>
                <Button>Mark resolved</Button>
              </form>
            )}
            {pattern.status !== "open" && (
              <form action={setStatus("open")}>
                <Button variant="secondary">Reopen</Button>
              </form>
            )}
            {pattern.status !== "dismissed" && (
              <form action={setStatus("dismissed")}>
                <Button variant="secondary">Dismiss</Button>
              </form>
            )}
          </div>
        }
      />
      <p className="mb-4 text-sm text-muted">
        {pattern.hitCount} failed traces · judge: {pattern.judgeName} · status: {pattern.status}
      </p>
      <Panel className="mb-4">
        <PanelHeader>Regression dataset</PanelHeader>
        <div className="px-4 py-3">
          <PatternToDataset
            datasets={datasets.map((d) => ({ id: d.id, name: d.name }))}
            action={savePatternToDatasetAction.bind(null, projectId, patternId)}
          />
        </div>
      </Panel>
      <Panel className="divide-y divide-line">
        {pattern.hits.map((hit) => (
          <Link
            key={hit.findingId}
            href={`/projects/${projectId}/traces/${hit.traceId}`}
            className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-glass-strong"
          >
            <SeverityBadge severity={hit.severity} />
            <span className="min-w-0 flex-1 truncate">{hit.summary}</span>
            <span className="font-mono text-xs text-muted">{hit.traceId.slice(0, 16)}</span>
            <span className="text-xs text-muted">{formatRelative(hit.createdAt)}</span>
          </Link>
        ))}
      </Panel>
    </>
  );
}
