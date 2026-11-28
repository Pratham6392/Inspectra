import { loadEnvFile } from "@inspectra/config";
import { newId, type ProjectScope, projectScope } from "@inspectra/core";
import {
  createDb,
  type DbHandle,
  EMBEDDING_DIMENSIONS,
  findings,
  judges,
  patternHits,
  patterns,
  projects,
  workspaces,
} from "@inspectra/db";
import type { LlmClient } from "@inspectra/llm";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assignPattern } from "./assign";

loadEnvFile();
const databaseUrl = process.env.DATABASE_URL;

const vector = () => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? 1 : 0));

/**
 * Embeds instantly, but runs `during` first: that is where the race window sits in production.
 * A grouping decision is only expected when `during` creates a pattern to shortlist; it then
 * answers "create", so the in-transaction re-check is what has to catch the race.
 */
function fakeLlm(during: () => Promise<void> = async () => {}, allowDecision = false): LlmClient {
  return {
    provider: "gemini",
    modelId: "fake",
    screenModelId: null,
    generateObject: (async () => {
      if (!allowDecision)
        throw new Error("no existing patterns, so no grouping decision is expected");
      return {
        output: { action: "create", patternId: "", title: "t", description: "d" },
        model: "fake",
        usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      };
    }) as unknown as LlmClient["generateObject"],
    embed: async () => {
      await during();
      return vector();
    },
  };
}

// DB-backed: assignPattern's correctness is about row locks, which only a real Postgres shows.
describe.skipIf(!databaseUrl)("assignPattern (Postgres)", () => {
  let handle: DbHandle;
  let scope: ProjectScope;
  const workspaceId = newId("ws");
  const projectId = newId("prj");
  const judgeId = newId("jdg");
  let findingId: string;

  beforeAll(async () => {
    handle = createDb(databaseUrl as string, { max: 4 });
    scope = projectScope(workspaceId, projectId);
    await handle.db.insert(workspaces).values({ id: workspaceId, name: "assign test" });
    await handle.db.insert(projects).values({ id: projectId, workspaceId, name: "assign test" });
    await handle.db.insert(judges).values({ id: judgeId, projectId, name: "j", prompt: "p" });
  });

  afterAll(async () => {
    await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await handle.close();
  });

  beforeEach(async () => {
    await handle.db.delete(patterns).where(eq(patterns.projectId, projectId));
    findingId = newId("fnd");
    await handle.db.insert(findings).values({
      id: findingId,
      projectId,
      traceId: newId("trc"),
      judgeId,
      verdict: "fail",
      failed: true,
      summary: "Reports success after payment tool returns an error",
      reason: "The tool failed at [2] but the answer at [3] says it worked.",
      model: "fake",
    });
  });

  const patternsInProject = () =>
    handle.db.select().from(patterns).where(eq(patterns.projectId, projectId));

  it("creates a pattern for a failed finding", async () => {
    const result = await assignPattern({ db: handle.db, llm: fakeLlm() }, scope, findingId);
    expect(result.status).toBe("created");
    const rows = await patternsInProject();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.hitCount).toBe(1);
  });

  it("skips when the finding is re-judged as a pass during the LLM work", async () => {
    const llm = fakeLlm(async () => {
      await handle.db
        .update(findings)
        .set({ verdict: "pass", failed: false, createdAt: new Date(Date.now() + 1000) })
        .where(eq(findings.id, findingId));
    });
    const result = await assignPattern({ db: handle.db, llm }, scope, findingId);
    expect(result).toEqual({ status: "skipped", reason: "finding passed" });
    expect(await patternsInProject()).toHaveLength(0);
  });

  it("skips when the finding is rewritten during the LLM work, leaving it to the newer job", async () => {
    const llm = fakeLlm(async () => {
      await handle.db
        .update(findings)
        .set({ summary: "Answers from memory when search fails", createdAt: new Date(0) })
        .where(eq(findings.id, findingId));
    });
    const result = await assignPattern({ db: handle.db, llm }, scope, findingId);
    expect(result).toEqual({ status: "skipped", reason: "finding changed" });
    expect(await patternsInProject()).toHaveLength(0);
  });

  it("skips when another job assigns the finding during the LLM work", async () => {
    const otherId = newId("pat");
    const llm = fakeLlm(async () => {
      await handle.db.insert(patterns).values({
        id: otherId,
        projectId,
        judgeId,
        title: "t",
        description: "d",
        embedding: vector(),
        hitCount: 1,
      });
      await handle.db.insert(patternHits).values({ patternId: otherId, findingId });
    }, true);
    const result = await assignPattern({ db: handle.db, llm }, scope, findingId);
    expect(result).toEqual({ status: "skipped", reason: "already assigned" });
    const rows = await patternsInProject();
    expect(rows.map((p) => [p.id, p.hitCount])).toEqual([[otherId, 1]]);
  });

  it("groups a finding exactly once when two jobs race", async () => {
    const deps = { db: handle.db, llm: fakeLlm() };
    const results = await Promise.all([
      assignPattern(deps, scope, findingId),
      assignPattern(deps, scope, findingId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["created", "skipped"]);
    const rows = await patternsInProject();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.hitCount).toBe(1);
  });

  it("does not see another project's finding", async () => {
    const other = projectScope(workspaceId, newId("prj"));
    const result = await assignPattern({ db: handle.db, llm: fakeLlm() }, other, findingId);
    expect(result).toEqual({ status: "skipped", reason: "finding not found" });
  });
});
