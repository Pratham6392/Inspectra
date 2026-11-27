import { getDataset, itemsAtVersion } from "@inspectra/evals";
import { notFound } from "next/navigation";
import { ItemForm } from "@/components/dataset-item-fields";
import {
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Panel,
  PanelHeader,
  Select,
  TextLink,
} from "@/components/ui";
import { toEditorText } from "@/lib/form-state";
import { previewValue } from "@/lib/format-eval";
import { db } from "@/server/db";
import {
  addDatasetItemAction,
  removeDatasetItemAction,
  updateDatasetItemAction,
} from "@/server/eval-actions";
import { requireProject } from "@/server/session";

export default async function DatasetDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; datasetId: string }>;
  searchParams: Promise<{ v?: string }>;
}) {
  const { projectId, datasetId } = await params;
  const { v } = await searchParams;
  const { scope } = await requireProject(projectId);
  // By id only: a name in the URL must not resolve to a dataset.
  const dataset = await getDataset(db, scope, datasetId);
  if (!dataset || dataset.id !== datasetId) notFound();

  const requested = Number.parseInt(v ?? "", 10);
  const version =
    Number.isInteger(requested) && requested >= 1 && requested <= dataset.currentVersion
      ? requested
      : dataset.currentVersion;
  const isCurrent = version === dataset.currentVersion;
  const items = version > 0 ? await itemsAtVersion(db, scope, datasetId, version) : [];
  const versions = Array.from(
    { length: dataset.currentVersion },
    (_, i) => dataset.currentVersion - i,
  );

  return (
    <>
      <div className="mb-2 text-sm">
        <TextLink href={`/projects/${projectId}/datasets`}>← Datasets</TextLink>
      </div>
      <PageHeader
        title={dataset.name}
        description={dataset.description || undefined}
        actions={
          versions.length > 0 && (
            <form className="flex items-center gap-2">
              <Select name="v" aria-label="Version" defaultValue={String(version)}>
                {versions.map((n) => (
                  <option key={n} value={n}>
                    v{n}
                    {n === dataset.currentVersion ? " (current)" : ""}
                  </option>
                ))}
              </Select>
              <Button variant="secondary">View</Button>
            </form>
          )
        }
      />
      <p className="mb-4 text-sm text-muted">
        <span className="font-mono">{items.length}</span> items at{" "}
        <span className="font-mono">v{version}</span>
        {!isCurrent && " · an older version is read-only"}
      </p>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="space-y-3">
          {items.length === 0 ? (
            <EmptyState title="No items at this version">
              Add an item here, or save traces from a trace or pattern page.
            </EmptyState>
          ) : (
            <Panel className="divide-y divide-line">
              {items.map((item) => (
                <div key={item.id} className="space-y-2 px-4 py-3 text-sm">
                  <div className="grid gap-2 md:grid-cols-2">
                    <div className="min-w-0">
                      <div className="text-xs tracking-wide text-muted uppercase">Input</div>
                      <div className="truncate font-mono text-xs">{previewValue(item.input)}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs tracking-wide text-muted uppercase">Expected</div>
                      <div className="truncate font-mono text-xs">
                        {item.expectedOutput === null ? (
                          <span className="text-muted">none</span>
                        ) : (
                          previewValue(item.expectedOutput)
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span className="font-mono">v{item.versionAdded}</span>
                    {item.sourceTraceId && (
                      <TextLink
                        href={`/projects/${projectId}/traces/${item.sourceTraceId}`}
                        className="font-mono"
                      >
                        trace {item.sourceTraceId.slice(0, 16)}
                      </TextLink>
                    )}
                    {item.sourcePatternId && <Badge tone="neutral">from pattern</Badge>}
                    {item.notes && <span className="min-w-0 flex-1 truncate">{item.notes}</span>}
                  </div>
                  {isCurrent && (
                    <details>
                      <summary className="cursor-pointer text-xs text-accent">
                        Edit or remove
                      </summary>
                      <div className="mt-3 space-y-3">
                        <ItemForm
                          idPrefix={`edit-${item.id}`}
                          submitLabel="Save changes"
                          action={updateDatasetItemAction.bind(null, projectId, datasetId, item.id)}
                          defaults={{
                            input: toEditorText(item.input),
                            expected: toEditorText(item.expectedOutput),
                            notes: item.notes,
                          }}
                        />
                        <form
                          action={removeDatasetItemAction.bind(null, projectId, datasetId, item.id)}
                        >
                          <Button variant="danger">Remove item</Button>
                        </form>
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </Panel>
          )}
        </div>

        <Panel className="h-fit">
          <PanelHeader>Add item</PanelHeader>
          <div className="p-4">
            <ItemForm
              idPrefix="add"
              submitLabel="Add item"
              action={addDatasetItemAction.bind(null, projectId, datasetId)}
            />
          </div>
        </Panel>
      </div>
    </>
  );
}
