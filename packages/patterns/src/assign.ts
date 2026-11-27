import { newId, type ProjectScope } from "@inspectra/core";
import { type Database, findings, patternHits, patterns } from "@inspectra/db";
import type { LlmClient } from "@inspectra/llm";
import { and, cosineDistance, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";

const SHORTLIST_SIZE = 10;

const decisionSchema = z.object({
  action: z.enum(["attach", "create"]),
  patternId: z
    .string()
    .describe("Id of the existing pattern when action is 'attach'; empty otherwise."),
  title: z.string().describe("Short name for a NEW pattern (max ~8 words); empty when attaching."),
  description: z
    .string()
    .describe(
      "1-2 sentences describing what failures belong to the NEW pattern; empty when attaching.",
    ),
});

const SYSTEM_PROMPT = `You group failures of an AI agent into recurring patterns.
You receive one new failure and a shortlist of existing patterns (most similar first).
Attach the failure to an existing pattern only if it is clearly the same underlying problem.
Otherwise create a new pattern with a general title that future similar failures would also fit.`;

export interface AssignPatternDeps {
  db: Database;
  llm: LlmClient;
}

export type AssignResult =
  | { status: "attached" | "created"; patternId: string }
  | { status: "skipped"; reason: string };

/**
 * Embedding shortlist, then an LLM decision. Idempotent: a finding that
 * already belongs to a pattern is skipped.
 */
export async function assignPattern(
  deps: AssignPatternDeps,
  scope: ProjectScope,
  findingId: string,
): Promise<AssignResult> {
  const { db, llm } = deps;

  const [finding] = await db
    .select()
    .from(findings)
    .where(and(eq(findings.projectId, scope.projectId), eq(findings.id, findingId)))
    .limit(1);
  if (!finding) return { status: "skipped", reason: "finding not found" };
  if (!finding.failed) return { status: "skipped", reason: "finding passed" };

  const [existingHit] = await db
    .select({ patternId: patternHits.patternId })
    .from(patternHits)
    .where(eq(patternHits.findingId, findingId))
    .limit(1);
  if (existingHit) return { status: "skipped", reason: "already assigned" };

  const text = `${finding.summary}\n${finding.reason}`;
  const embedding = await llm.embed(text);

  const distance = cosineDistance(patterns.embedding, embedding);
  const shortlist = await db
    .select({
      id: patterns.id,
      title: patterns.title,
      description: patterns.description,
      similarity: sql<number>`1 - (${distance})`,
    })
    .from(patterns)
    .where(
      and(
        eq(patterns.projectId, scope.projectId),
        eq(patterns.judgeId, finding.judgeId),
        ne(patterns.status, "dismissed"),
      ),
    )
    .orderBy(distance)
    .limit(SHORTLIST_SIZE);

  let decision: z.infer<typeof decisionSchema> = {
    action: "create",
    patternId: "",
    title: finding.summary.slice(0, 80) || "Unnamed failure",
    description: finding.reason.slice(0, 300),
  };

  if (shortlist.length > 0) {
    const candidates = shortlist
      .map(
        (p) => `- id=${p.id} (similarity ${p.similarity.toFixed(2)}): ${p.title}. ${p.description}`,
      )
      .join("\n");
    decision = await llm.generateObject({
      system: SYSTEM_PROMPT,
      prompt: `New failure:\nSummary: ${finding.summary}\nDetails: ${finding.reason}\n\nExisting patterns:\n${candidates}`,
      schema: decisionSchema,
    });
    // Guard against the model inventing an id.
    if (decision.action === "attach" && !shortlist.some((p) => p.id === decision.patternId)) {
      decision = { ...decision, action: "create" };
    }
  }

  return db.transaction(async (tx) => {
    const now = new Date();
    let patternId: string;
    let status: "attached" | "created";

    if (decision.action === "attach") {
      patternId = decision.patternId;
      status = "attached";
      await tx
        .update(patterns)
        .set({
          hitCount: sql`${patterns.hitCount} + 1`,
          lastSeen: now,
          // A new failure on a resolved pattern means it came back.
          status: sql`case when ${patterns.status} = 'resolved' then 'open'::pattern_status else ${patterns.status} end`,
        })
        .where(eq(patterns.id, patternId));
    } else {
      patternId = newId("pat");
      status = "created";
      await tx.insert(patterns).values({
        id: patternId,
        projectId: scope.projectId,
        judgeId: finding.judgeId,
        title: decision.title || finding.summary.slice(0, 80) || "Unnamed failure",
        description: decision.description || finding.reason.slice(0, 300),
        embedding,
        hitCount: 1,
        firstSeen: now,
        lastSeen: now,
      });
    }

    await tx.insert(patternHits).values({ patternId, findingId }).onConflictDoNothing();
    return { status, patternId };
  });
}
