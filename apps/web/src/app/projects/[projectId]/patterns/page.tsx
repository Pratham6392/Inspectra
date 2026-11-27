import { listPatterns } from "@inspectra/patterns";
import Link from "next/link";
import { Badge, EmptyState, PageHeader, Panel, TextLink, type Tone } from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { db } from "@/server/db";
import { requireProject } from "@/server/session";

const STATUS_TONE: Record<"open" | "resolved" | "dismissed", Tone> = {
  open: "danger",
  resolved: "ok",
  dismissed: "neutral",
};

export default async function PatternsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { scope } = await requireProject(projectId);
  const patterns = await listPatterns(db, scope);

  return (
    <>
      <PageHeader
        title="Patterns"
        description="Recurring failures. Each failed judgement is matched to similar ones, so you fix a problem once instead of reading every trace."
      />
      {patterns.length === 0 ? (
        <EmptyState title="No patterns yet">
          Patterns appear once a <TextLink href={`/projects/${projectId}/judges`}>judge</TextLink>{" "}
          marks traces as failed.
        </EmptyState>
      ) : (
        <div className="grid gap-3">
          {patterns.map((p) => (
            <Link key={p.id} href={`/projects/${projectId}/patterns/${p.id}`}>
              <Panel className="flex flex-wrap items-start gap-4 p-4 transition-colors hover:border-line-strong">
                <div className="w-16 shrink-0 text-center">
                  <div className="text-2xl font-semibold">{p.hitCount}</div>
                  <div className="text-xs text-muted">{p.hitCount === 1 ? "trace" : "traces"}</div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{p.title}</span>
                    <Badge tone={STATUS_TONE[p.status]}>{p.status}</Badge>
                  </div>
                  <p className="mt-1 text-sm text-muted">{p.description}</p>
                  <p className="mt-2 text-xs text-muted">
                    {p.judgeName} · last seen {formatRelative(p.lastSeen)} · first seen{" "}
                    {formatRelative(p.firstSeen)}
                  </p>
                </div>
              </Panel>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
