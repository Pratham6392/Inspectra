import { JUDGE_TEMPLATES, listJudges } from "@inspectra/judges";
import { JudgeForm } from "@/components/judge-form";
import { Badge, Button, EmptyState, PageHeader, Panel, TextLink } from "@/components/ui";
import {
  createJudgeAction,
  deleteJudgeAction,
  runJudgeOnRecentAction,
  toggleJudgeAction,
} from "@/server/actions";
import { db } from "@/server/db";
import { requireProject } from "@/server/session";

export default async function JudgesPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { scope } = await requireProject(projectId);
  const judges = await listJudges(db, scope);

  return (
    <>
      <PageHeader
        title="Judges"
        description="A judge reads each finished trace and decides if it passed or failed: an LLM against your criteria, or a code grader with deterministic checks. Failed runs are grouped into Patterns."
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="space-y-3">
          {judges.length === 0 && (
            <EmptyState title="No judges yet">
              Create one from a template to start detecting failures.
            </EmptyState>
          )}
          {judges.map((j) => (
            <Panel key={j.id} className="p-4">
              <div className="flex flex-wrap items-center gap-2">
                <TextLink href={`/projects/${projectId}/judges/${j.id}`} className="font-medium">
                  {j.name}
                </TextLink>
                {j.kind === "code" && <Badge tone="accent">code grader</Badge>}
                <Badge tone={j.enabled ? "ok" : "neutral"}>{j.enabled ? "active" : "paused"}</Badge>
                <span className="text-xs text-muted">samples {j.sampleRate}% of traces</span>
                <div className="ml-auto flex flex-wrap gap-2">
                  <form action={runJudgeOnRecentAction.bind(null, projectId, j.id)}>
                    <Button variant="secondary" title="Grade the 50 most recent traces now">
                      Run on recent traces
                    </Button>
                  </form>
                  <form action={toggleJudgeAction.bind(null, projectId, j.id, !j.enabled)}>
                    <Button variant="secondary">{j.enabled ? "Pause" : "Resume"}</Button>
                  </form>
                  <form action={deleteJudgeAction.bind(null, projectId, j.id)}>
                    <Button variant="danger">Delete</Button>
                  </form>
                </div>
              </div>
              <p className="mt-2 line-clamp-3 whitespace-pre-line text-sm text-muted">{j.prompt}</p>
            </Panel>
          ))}
        </div>

        <Panel className="h-fit p-4">
          <h2 className="mb-4 font-semibold">New judge</h2>
          <JudgeForm templates={JUDGE_TEMPLATES} action={createJudgeAction.bind(null, projectId)} />
        </Panel>
      </div>
    </>
  );
}
