import { getDataset, getRun, itemsAtVersion } from "@inspectra/evals";
import { notFound } from "next/navigation";
import { Badge, EmptyState, PageHeader, Panel, Stat, TextLink } from "@/components/ui";
import { RUN_STATUS_TONE, readSummary } from "@/lib/eval-run";
import { formatCost, formatDuration } from "@/lib/format";
import { formatRate, previewValue } from "@/lib/format-eval";
import { db } from "@/server/db";
import { requireProject } from "@/server/session";

export default async function EvalRunPage({
  params,
}: {
  params: Promise<{ projectId: string; runId: string }>;
}) {
  const { projectId, runId } = await params;
  const { scope } = await requireProject(projectId);
  const data = await getRun(db, scope, runId);
  if (!data) notFound();
  const { run, items } = data;
  const [dataset, datasetItems] = await Promise.all([
    getDataset(db, scope, run.datasetId),
    itemsAtVersion(db, scope, run.datasetId, run.datasetVersion),
  ]);
  const s = readSummary(run.summaryMetrics);

  // Trials grouped under their dataset item, in dataset order.
  const trialsByItem = new Map<string, typeof items>();
  for (const trial of items) {
    trialsByItem.set(trial.datasetItemId, [
      ...(trialsByItem.get(trial.datasetItemId) ?? []),
      trial,
    ]);
  }
  const k = run.trialsPerItem;

  return (
    <>
      <div className="mb-2 text-sm">
        <TextLink href={`/projects/${projectId}/evals`}>← Evals</TextLink>
      </div>
      <PageHeader
        title={run.name}
        description={`${dataset?.name ?? "(deleted dataset)"} v${run.datasetVersion}${run.versionTag ? ` · ${run.versionTag}` : ""}`}
        actions={<Badge tone={RUN_STATUS_TONE[run.status] ?? "neutral"}>{run.status}</Badge>}
      />

      <Panel className="mb-6 flex flex-wrap gap-x-8 gap-y-3 px-4 py-3 text-sm">
        <Stat label="Pass rate">
          <span className="font-mono">{formatRate(s.pass_rate)}</span>
        </Stat>
        <Stat label={`pass@${k}`}>
          <span className="font-mono">{formatRate(s.pass_at_k)}</span>
        </Stat>
        <Stat label={`pass^${k}`}>
          <span className="font-mono">{formatRate(s.pass_pow_k)}</span>
        </Stat>
        <Stat label="Avg latency">
          <span className="font-mono">
            {s.avg_latency_ms == null ? "n/a" : formatDuration(Math.round(s.avg_latency_ms))}
          </span>
        </Stat>
        <Stat label="Total cost">
          <span className="font-mono">{formatCost(s.total_cost_usd)}</span>
        </Stat>
        <Stat label="Graded trials">
          <span className="font-mono">
            {s.graded_trials ?? 0} / {items.length}
          </span>
        </Stat>
      </Panel>

      {datasetItems.length === 0 ? (
        <EmptyState title="No items">This run's dataset version has no items.</EmptyState>
      ) : (
        <Panel className="divide-y divide-line">
          {datasetItems.map((item) => {
            const trials = (trialsByItem.get(item.id) ?? []).sort(
              (a, b) => a.trialIndex - b.trialIndex,
            );
            return (
              <div key={item.id} className="space-y-2 px-4 py-3 text-sm">
                <div className="truncate font-mono text-xs">{previewValue(item.input, 200)}</div>
                {trials.length === 0 && (
                  <p className="text-xs text-muted">No trials registered yet.</p>
                )}
                {trials.map((t) => (
                  <div key={t.id} className="rounded-md border border-line px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted">trial {t.trialIndex + 1}</span>
                      {t.status === "pending" ? (
                        <Badge tone="neutral">pending</Badge>
                      ) : t.status === "error" ? (
                        <Badge tone="neutral">grading error</Badge>
                      ) : t.passed === null ? (
                        <Badge tone="neutral">no graders</Badge>
                      ) : (
                        <Badge tone={t.passed ? "ok" : "danger"}>
                          {t.passed ? "passed" : "failed"}
                        </Badge>
                      )}
                      {t.latencyMs !== null && (
                        <span className="font-mono text-xs text-muted">
                          {formatDuration(t.latencyMs)}
                        </span>
                      )}
                      {t.traceId && (
                        <TextLink
                          href={`/projects/${projectId}/traces/${t.traceId}`}
                          className="ml-auto font-mono text-xs"
                        >
                          trace {t.traceId.slice(0, 16)}
                        </TextLink>
                      )}
                    </div>
                    {t.error && <p className="mt-1 text-xs text-muted">{t.error}</p>}
                    {t.graderResults.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {t.graderResults.map((g) => (
                          <li key={g.grader_id} className="flex items-start gap-2 text-xs">
                            <Badge tone={g.passed ? "ok" : "danger"}>
                              {g.passed ? "pass" : "fail"}
                            </Badge>
                            <span className="font-medium">{g.name}</span>
                            <span className="min-w-0 flex-1 text-muted">{g.reason}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </Panel>
      )}
    </>
  );
}
