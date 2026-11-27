"use server";

import { createApiKey, createProject, revokeApiKey } from "@inspectra/auth";
import { ValidationError } from "@inspectra/core";
import {
  createJudge,
  deleteJudge,
  getJudgeTemplateV2,
  MAX_JUDGE_PROMPT_CHARS,
  setJudgeEnabled,
} from "@inspectra/judges";
import { type PatternStatus, setPatternStatus } from "@inspectra/patterns";
import { jobId, QUEUES } from "@inspectra/queue";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { type FormState, parseJsonOrText } from "@/lib/form-state";
import { auth } from "./auth";
import { db, traceStore } from "./db";
import { queues } from "./queue";
import { requireProject, requireWorkspace } from "./session";

const BACKFILL_LIMIT = 50;

/**
 * All dashboard mutations. Each action re-checks access via requireProject,
 * so a forged form can't touch another tenant's data.
 */

export async function createProjectAction(formData: FormData) {
  const { workspace } = await requireWorkspace();
  const name = z.string().trim().min(1).max(80).parse(formData.get("name"));
  const project = await createProject(db, workspace.id, name);
  redirect(`/projects/${project.id}/settings`);
}

export async function createApiKeyAction(
  projectId: string,
  _prev: { secret: string | null },
  formData: FormData,
): Promise<{ secret: string | null }> {
  const { scope } = await requireProject(projectId);
  const name = z.string().trim().min(1).max(80).catch("Default key").parse(formData.get("name"));
  const key = await createApiKey(db, scope, name);
  revalidatePath(`/projects/${projectId}/settings`);
  return { secret: key.secret };
}

export async function revokeApiKeyAction(projectId: string, keyId: string) {
  const { scope } = await requireProject(projectId);
  await revokeApiKey(db, scope, keyId);
  revalidatePath(`/projects/${projectId}/settings`);
}

const judgeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("llm"),
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(10).max(MAX_JUDGE_PROMPT_CHARS),
    sampleRate: z.coerce.number().int().min(0).max(100),
    template: z.string().trim().max(60).optional(),
  }),
  z.object({
    kind: z.literal("code"),
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().max(MAX_JUDGE_PROMPT_CHARS).default(""),
    sampleRate: z.coerce.number().int().min(0).max(100),
    codeConfig: z.string().max(100_000),
  }),
]);

export async function createJudgeAction(
  projectId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { scope } = await requireProject(projectId);
  const parsed = judgeSchema.safeParse({
    kind: formData.get("kind") ?? "llm",
    name: formData.get("name"),
    prompt: formData.get("prompt") ?? undefined,
    sampleRate: formData.get("sampleRate"),
    template: formData.get("template") || undefined,
    codeConfig: formData.get("codeConfig") ?? undefined,
  });
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Invalid judge", message: null };
  const input = parsed.data;
  try {
    if (input.kind === "code") {
      // createJudge validates the checks with the code-grader schema (a ValidationError here).
      await createJudge(db, scope, {
        kind: "code",
        name: input.name,
        prompt: input.prompt,
        sampleRate: input.sampleRate,
        codeConfig: parseJsonOrText(input.codeConfig),
      });
    } else {
      // Categories come from the server-side template, never from the form, so they are trusted.
      const template = input.template ? getJudgeTemplateV2(input.template) : undefined;
      await createJudge(db, scope, {
        name: input.name,
        prompt: input.prompt,
        sampleRate: input.sampleRate,
        template: template?.id ?? null,
        categories: template?.categories ?? [],
      });
    }
  } catch (err) {
    if (err instanceof ValidationError) return { error: err.message, message: null };
    throw err;
  }
  revalidatePath(`/projects/${projectId}/judges`, "layout");
  return { error: null, message: "Judge created." };
}

export async function toggleJudgeAction(projectId: string, judgeId: string, enabled: boolean) {
  const { scope } = await requireProject(projectId);
  await setJudgeEnabled(db, scope, judgeId, enabled);
  revalidatePath(`/projects/${projectId}/judges`, "layout");
}

/**
 * Judges normally grade traces as they finish. This grades the most recent traces now,
 * so a newly created or edited judge can be tried on existing data. Findings are
 * upserted, so re-running replaces previous verdicts instead of duplicating them.
 */
export async function runJudgeOnRecentAction(projectId: string, judgeId: string) {
  const { scope } = await requireProject(projectId);
  // listTraces leaves eval traces out by default; the gate would skip them anyway.
  const page = await traceStore.listTraces(scope, { limit: BACKFILL_LIMIT });
  const runId = Date.now().toString(36);
  await Promise.all(
    page.items.map((t) =>
      queues.add(
        QUEUES.judgeRun,
        { scope, traceId: t.traceId, judgeId, mode: "manual" },
        { jobId: jobId("judge-manual", runId, scope.projectId, t.traceId, judgeId) },
      ),
    ),
  );
  revalidatePath(`/projects/${projectId}/judges`, "layout");
}

export async function deleteJudgeAction(projectId: string, judgeId: string) {
  const { scope } = await requireProject(projectId);
  await deleteJudge(db, scope, judgeId);
  revalidatePath(`/projects/${projectId}/judges`, "layout");
}

export async function setPatternStatusAction(
  projectId: string,
  patternId: string,
  status: PatternStatus,
) {
  const { scope } = await requireProject(projectId);
  await setPatternStatus(db, scope, patternId, status);
  revalidatePath(`/projects/${projectId}/patterns`);
  revalidatePath(`/projects/${projectId}/patterns/${patternId}`);
}

export async function signOutAction() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/login");
}
