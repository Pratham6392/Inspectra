/**
 * Test-only helpers for DB-backed tests: each test file creates its own workspace and
 * projects with random ids against the local DATABASE_URL and deletes them afterwards.
 */
import { loadEnvFile } from "@inspectra/config";
import { newId, type ProjectScope, projectScope } from "@inspectra/core";
import { createDb, type DbHandle, judges, projects, traces, workspaces } from "@inspectra/db";
import { eq } from "drizzle-orm";

loadEnvFile();

export const hasDatabase = Boolean(process.env.DATABASE_URL);

export interface TestTenant {
  handle: DbHandle;
  scope: ProjectScope;
  other: ProjectScope;
  cleanup: () => Promise<void>;
}

export async function createTestTenant(): Promise<TestTenant> {
  const handle = createDb(process.env.DATABASE_URL as string, { max: 4 });
  const workspaceId = newId("wst");
  await handle.db.insert(workspaces).values({ id: workspaceId, name: "evals test" });
  const scope = projectScope(workspaceId, newId("prjt"));
  const other = projectScope(workspaceId, newId("prjt"));
  await handle.db.insert(projects).values([
    { id: scope.projectId, workspaceId, name: "a" },
    { id: other.projectId, workspaceId, name: "b" },
  ]);
  return {
    handle,
    scope,
    other,
    cleanup: async () => {
      await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await handle.close();
    },
  };
}

export async function insertTrace(tenant: TestTenant, scope: ProjectScope, traceId = newId("tr")) {
  const now = new Date();
  await tenant.handle.db
    .insert(traces)
    .values({ projectId: scope.projectId, traceId, startTime: now, endTime: now });
  return traceId;
}

export async function insertJudge(tenant: TestTenant, scope: ProjectScope, name = "judge") {
  const id = newId("jdg");
  await tenant.handle.db
    .insert(judges)
    .values({ id, projectId: scope.projectId, name, prompt: "Did the agent do the job?" });
  return id;
}
