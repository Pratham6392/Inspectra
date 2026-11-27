import { listApiKeys } from "@inspectra/auth";
import { ApiKeyForm } from "@/components/api-key-form";
import { Badge, Button, CodeBlock, PageHeader, Panel } from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { createApiKeyAction, revokeApiKeyAction } from "@/server/actions";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { requireProject } from "@/server/session";

export default async function SettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { scope } = await requireProject(projectId);
  const keys = await listApiKeys(db, scope);

  const snippet = `pip install -e sdks/python   # from the Inspectra repo

import inspectra

inspectra.init(
    api_key="insp_...",
    host="${env.NEXT_PUBLIC_INGEST_URL}",
)

@inspectra.observe(kind="agent")
def my_agent(question: str) -> str:
    ...`;

  return (
    <>
      <PageHeader title="Settings" description={`Project id: ${projectId}`} />

      <section className="mb-8">
        <h2 className="mb-3 font-semibold">API keys</h2>
        <Panel className="mb-4 p-4">
          <ApiKeyForm action={createApiKeyAction.bind(null, projectId)} />
        </Panel>
        <Panel className="divide-y divide-line">
          {keys.length === 0 && <p className="px-4 py-3 text-sm text-muted">No keys yet.</p>}
          {keys.map((k) => (
            <div key={k.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <span className="font-medium">{k.name}</span>
              <code className="font-mono text-xs text-muted">{k.keyPrefix}…</code>
              <span className="text-xs text-muted">
                created {formatRelative(k.createdAt)}
                {k.lastUsedAt ? ` · last used ${formatRelative(k.lastUsedAt)}` : " · never used"}
              </span>
              <div className="ml-auto">
                {k.revokedAt ? (
                  <Badge tone="danger">revoked</Badge>
                ) : (
                  <form action={revokeApiKeyAction.bind(null, projectId, k.id)}>
                    <Button variant="danger">Revoke</Button>
                  </form>
                )}
              </div>
            </div>
          ))}
        </Panel>
      </section>

      <section>
        <h2 className="mb-3 font-semibold">Send your first trace</h2>
        <Panel className="p-4">
          <CodeBlock>{snippet}</CodeBlock>
          <p className="mt-3 text-sm text-muted">
            Any OpenTelemetry exporter works too: send OTLP/HTTP to{" "}
            <code className="font-mono">{env.NEXT_PUBLIC_INGEST_URL}/v1/traces</code> with header{" "}
            <code className="font-mono">Authorization: Bearer insp_…</code>.
          </p>
        </Panel>
      </section>
    </>
  );
}
