import Link from "next/link";
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Panel,
  Select,
  StatusBadge,
  TextLink,
} from "@/components/ui";
import { formatCost, formatDuration, formatRelative, formatTokens } from "@/lib/format";
import { traceStore } from "@/server/db";
import { requireProject } from "@/server/session";

export default async function TracesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ q?: string; status?: string; cursor?: string }>;
}) {
  const { projectId } = await params;
  const { q, status, cursor } = await searchParams;
  const { scope } = await requireProject(projectId);

  const page = await traceStore.listTraces(scope, {
    search: q || undefined,
    status: status === "error" || status === "ok" ? status : undefined,
    cursor: cursor ?? null,
    limit: 50,
  });

  const base = `/projects/${projectId}/traces`;
  const nextHref = page.nextCursor
    ? `${base}?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), cursor: page.nextCursor })}`
    : null;

  return (
    <>
      <PageHeader
        title="Traces"
        description="Every agent run, newest first. Click a run to see each step."
      />

      <form className="mb-4 flex flex-wrap gap-2" action={base}>
        <Input
          name="q"
          defaultValue={q}
          placeholder="Search by name, trace id, session or user"
          className="max-w-sm"
        />
        <Select name="status" defaultValue={status ?? ""} aria-label="Status">
          <option value="">All statuses</option>
          <option value="error">Errors only</option>
          <option value="ok">OK only</option>
        </Select>
        <Button variant="secondary">Filter</Button>
      </form>

      {page.items.length === 0 ? (
        <EmptyState title={q || status ? "No traces match these filters" : "No traces yet"}>
          {!(q || status) && (
            <>
              Create an API key in{" "}
              <TextLink href={`/projects/${projectId}/settings`}>Settings</TextLink> and run the
              Python SDK quickstart. Traces appear here within seconds.
            </>
          )}
        </EmptyState>
      ) : (
        <Panel className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Input</th>
                <th className="px-4 py-2 text-right font-medium">Steps</th>
                <th className="px-4 py-2 text-right font-medium">Duration</th>
                <th className="px-4 py-2 text-right font-medium">Tokens</th>
                <th className="px-4 py-2 text-right font-medium">Cost</th>
                <th className="px-4 py-2 text-right font-medium">Started</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((t) => (
                <tr
                  key={t.traceId}
                  className="border-b border-line last:border-0 hover:bg-glass-strong"
                >
                  <td className="px-4 py-2.5">
                    <Link href={`${base}/${t.traceId}`} className="font-medium hover:text-accent">
                      {t.name ?? "(unnamed)"}
                    </Link>
                    <div className="font-mono text-[11px] text-muted">{t.traceId.slice(0, 16)}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={t.status} />
                  </td>
                  <td className="max-w-xs truncate px-4 py-2.5 text-muted">
                    {t.inputPreview ?? "—"}
                  </td>
                  <td className="px-4 py-2.5 text-right">{t.spanCount}</td>
                  <td className="px-4 py-2.5 text-right">
                    {formatDuration(t.endTime.getTime() - t.startTime.getTime())}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {formatTokens(t.inputTokens + t.outputTokens)}
                  </td>
                  <td className="px-4 py-2.5 text-right">{formatCost(t.totalCost)}</td>
                  <td className="px-4 py-2.5 text-right text-muted">
                    {formatRelative(t.startTime)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      {nextHref && (
        <div className="mt-4 flex justify-end">
          <TextLink href={nextHref}>Older traces →</TextLink>
        </div>
      )}
    </>
  );
}
