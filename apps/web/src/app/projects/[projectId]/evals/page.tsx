import { listDatasets, listRuns } from "@inspectra/evals";
import Link from "next/link";
import { Badge, Button, EmptyState, PageHeader, Panel } from "@/components/ui";
import { RUN_STATUS_TONE, readSummary } from "@/lib/eval-run";
import { formatCost, formatDuration, formatRelative } from "@/lib/format";
import { formatRate } from "@/lib/format-eval";
import { db } from "@/server/db";
import { requireProject } from "@/server/session";

export default async function EvalsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { scope } = await requireProject(projectId);
  const [runs, datasets] = await Promise.all([
    listRuns(db, scope, { limit: 100 }),
    listDatasets(db, scope),
  ]);
  const datasetName = new Map(datasets.map((d) => [d.id, d.name]));

  return (
    <>
      <PageHeader
        title="Evals"
        description="Each run executes every dataset item one or more times and grades the traces. Pick a baseline and a candidate to compare two runs."
      />
      {runs.length === 0 ? (
        <EmptyState title="No eval runs yet">
          Start a run from the SDK against a dataset; its trials and grades show up here.
        </EmptyState>
      ) : (
        <form action={`/projects/${projectId}/evals/compare`} method="get">
          <Panel className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-3 py-2.5 font-medium" title="Baseline">
                    Base
                  </th>
                  <th className="px-3 py-2.5 font-medium" title="Candidate">
                    Cand
                  </th>
                  <th className="px-3 py-2.5 font-medium">Run</th>
                  <th className="px-3 py-2.5 font-medium">Dataset</th>
                  <th className="px-3 py-2.5 font-medium">Trials</th>
                  <th className="px-3 py-2.5 font-medium">Pass rate</th>
                  <th className="px-3 py-2.5 font-medium">pass@k</th>
                  <th className="px-3 py-2.5 font-medium">pass^k</th>
                  <th className="px-3 py-2.5 font-medium">Avg latency</th>
                  <th className="px-3 py-2.5 font-medium">Cost</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {runs.map((run, i) => {
                  const s = readSummary(run.summaryMetrics);
                  return (
                    <tr key={run.id} className="hover:bg-glass-strong">
                      <td className="px-3 py-2.5">
                        <input
                          type="radio"
                          name="baseline"
                          value={run.id}
                          defaultChecked={i === 1}
                          aria-label={`Use ${run.name} as baseline`}
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <input
                          type="radio"
                          name="candidate"
                          value={run.id}
                          defaultChecked={i === 0}
                          aria-label={`Use ${run.name} as candidate`}
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <Link
                          href={`/projects/${projectId}/evals/${run.id}`}
                          className="font-medium text-accent hover:underline"
                        >
                          {run.name}
                        </Link>
                        <div className="text-xs text-muted">
                          {run.versionTag && <span className="font-mono">{run.versionTag} · </span>}
                          {formatRelative(run.createdAt)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        {datasetName.get(run.datasetId) ?? "(deleted)"}{" "}
                        <span className="font-mono text-xs text-muted">v{run.datasetVersion}</span>
                      </td>
                      <td className="px-3 py-2.5 font-mono">{run.trialsPerItem}</td>
                      <td className="px-3 py-2.5 font-mono">{formatRate(s.pass_rate)}</td>
                      <td className="px-3 py-2.5 font-mono">{formatRate(s.pass_at_k)}</td>
                      <td className="px-3 py-2.5 font-mono">{formatRate(s.pass_pow_k)}</td>
                      <td className="px-3 py-2.5 font-mono">
                        {s.avg_latency_ms == null
                          ? "n/a"
                          : formatDuration(Math.round(s.avg_latency_ms))}
                      </td>
                      <td className="px-3 py-2.5 font-mono">{formatCost(s.total_cost_usd)}</td>
                      <td className="px-3 py-2.5">
                        <Badge tone={RUN_STATUS_TONE[run.status] ?? "neutral"}>{run.status}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>
          {runs.length >= 2 && (
            <div className="mt-3">
              <Button>Compare selected runs</Button>
            </div>
          )}
        </form>
      )}
    </>
  );
}
