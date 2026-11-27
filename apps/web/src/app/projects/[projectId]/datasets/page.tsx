import { listDatasets } from "@inspectra/evals";
import Link from "next/link";
import { CreateDatasetForm } from "@/components/create-dataset-form";
import { EmptyState, PageHeader, Panel } from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { db } from "@/server/db";
import { createDatasetAction } from "@/server/eval-actions";
import { requireProject } from "@/server/session";

export default async function DatasetsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { scope } = await requireProject(projectId);
  const datasets = await listDatasets(db, scope);

  return (
    <>
      <PageHeader
        title="Datasets"
        description="Versioned sets of inputs to evaluate your agent on. Every change creates a new version, so past eval runs stay reproducible."
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div>
          {datasets.length === 0 ? (
            <EmptyState title="No datasets yet">
              Create one here, or save traces to a dataset from a trace or pattern page.
            </EmptyState>
          ) : (
            <Panel className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Name</th>
                    <th className="px-4 py-2.5 font-medium">Version</th>
                    <th className="px-4 py-2.5 font-medium">Items</th>
                    <th className="px-4 py-2.5 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {datasets.map((d) => (
                    <tr key={d.id} className="hover:bg-glass-strong">
                      <td className="px-4 py-2.5">
                        <Link
                          href={`/projects/${projectId}/datasets/${d.id}`}
                          className="font-medium text-accent hover:underline"
                        >
                          {d.name}
                        </Link>
                        {d.description && (
                          <div className="truncate text-xs text-muted">{d.description}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono">v{d.currentVersion}</td>
                      <td className="px-4 py-2.5 font-mono">{d.itemCount}</td>
                      <td className="px-4 py-2.5 text-muted">{formatRelative(d.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}
        </div>
        <Panel className="h-fit p-4">
          <h2 className="mb-4 font-semibold">New dataset</h2>
          <CreateDatasetForm action={createDatasetAction.bind(null, projectId)} />
        </Panel>
      </div>
    </>
  );
}
