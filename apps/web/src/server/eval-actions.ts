"use server";

import { AppError, type ExpectedOutput, type ProjectScope } from "@inspectra/core";
import {
  addItem,
  addTracesFromPattern,
  createDataset,
  deleteAnnotation,
  MAX_ANNOTATION_NOTE_CHARS,
  parseExpectedOutput,
  type ReplayResult,
  removeItem,
  replayRequestSchema,
  replaySpan,
  updateItem,
  upsertAnnotation,
} from "@inspectra/evals";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { type FormState, parseJsonOrText } from "@/lib/form-state";
import { db, traceStore } from "./db";
import { getLlm } from "./llm";
import { requireProject } from "./session";

/**
 * Eval mutations: annotations, datasets and replay. Every action re-checks access with
 * requireProject and validates its form with zod before calling a repository.
 */

/** Turns expected failures into a message for the form; anything else is a real bug. */
function errorMessage(err: unknown): string {
  if (err instanceof z.ZodError) return err.issues[0]?.message ?? "Invalid input";
  if (err instanceof AppError) return err.message;
  throw err;
}

const fail = (error: string): FormState => ({ error, message: null });
const ok = (message: string): FormState => ({ error: null, message });

const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => v?.trim() ?? "");

// --- Annotations ------------------------------------------------------------------------------

const annotationFormSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  note: optionalText(MAX_ANNOTATION_NOTE_CHARS),
});

/** Stores the human verdict: overall (judgeId null) or agreement with one judge's finding. */
export async function annotateTraceAction(
  projectId: string,
  traceId: string,
  judgeId: string | null,
  formData: FormData,
) {
  const { scope, user } = await requireProject(projectId);
  const input = annotationFormSchema.parse({
    verdict: formData.get("verdict"),
    note: formData.get("note"),
  });
  await upsertAnnotation(db, scope, {
    traceId,
    judgeId,
    failed: input.verdict === "fail",
    note: input.note,
    createdBy: user.id,
  });
  revalidatePath(`/projects/${projectId}/traces/${traceId}`);
  if (judgeId) revalidatePath(`/projects/${projectId}/judges/${judgeId}`);
}

export async function clearAnnotationAction(
  projectId: string,
  traceId: string,
  judgeId: string | null,
) {
  const { scope } = await requireProject(projectId);
  await deleteAnnotation(db, scope, traceId, judgeId);
  revalidatePath(`/projects/${projectId}/traces/${traceId}`);
  if (judgeId) revalidatePath(`/projects/${projectId}/judges/${judgeId}`);
}

// --- Datasets ---------------------------------------------------------------------------------

/** An existing dataset id, or a name for a new one. */
const datasetTargetSchema = z
  .object({
    datasetId: z.string().trim().max(100).nullish(),
    newName: z.string().trim().max(120).nullish(),
  })
  .refine((v) => v.datasetId || v.newName, { message: "Pick a dataset or name a new one." });

async function resolveDatasetTarget(scope: ProjectScope, formData: FormData): Promise<string> {
  const target = datasetTargetSchema.parse({
    datasetId: formData.get("datasetId") || null,
    newName: formData.get("newName") || null,
  });
  if (target.datasetId) return target.datasetId;
  const created = await createDataset(db, scope, { name: target.newName ?? "" });
  return created.id;
}

/** Empty text is "no expectation"; anything else must be JSON matching the expected-output schema. */
function parseExpectedField(value: FormDataEntryValue | null): ExpectedOutput {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new z.ZodError([
      { code: "custom", path: ["expectedOutput"], message: "Expected output must be valid JSON." },
    ]);
  }
  return parseExpectedOutput(json);
}

const itemFormSchema = z.object({
  input: z.string().trim().min(1, "Input is required").max(200_000),
  notes: optionalText(4_000),
});

function parseItemForm(formData: FormData) {
  const fields = itemFormSchema.parse({
    input: formData.get("input"),
    notes: formData.get("notes"),
  });
  return {
    input: parseJsonOrText(fields.input),
    expectedOutput: parseExpectedField(formData.get("expectedOutput")),
    notes: fields.notes,
  };
}

export async function createDatasetAction(
  projectId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { scope } = await requireProject(projectId);
  let datasetId: string;
  try {
    const name = z.string().parse(formData.get("name") ?? "");
    const description = z
      .string()
      .max(1_000)
      .parse(formData.get("description") ?? "");
    datasetId = (await createDataset(db, scope, { name, description })).id;
  } catch (err) {
    return fail(errorMessage(err));
  }
  revalidatePath(`/projects/${projectId}/datasets`);
  redirect(`/projects/${projectId}/datasets/${datasetId}`);
}

/** Saves one trace as a dataset item; the trace must belong to the project. */
export async function saveTraceToDatasetAction(
  projectId: string,
  traceId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { scope } = await requireProject(projectId);
  try {
    const trace = await traceStore.getTrace(scope, traceId);
    if (!trace) return fail("Trace not found.");
    const item = parseItemForm(formData);
    const datasetId = await resolveDatasetTarget(scope, formData);
    const { version } = await addItem(db, scope, datasetId, { ...item, sourceTraceId: traceId });
    revalidatePath(`/projects/${projectId}/datasets`);
    revalidatePath(`/projects/${projectId}/datasets/${datasetId}`);
    return ok(`Saved as dataset version ${version}.`);
  } catch (err) {
    return fail(errorMessage(err));
  }
}

export async function savePatternToDatasetAction(
  projectId: string,
  patternId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { scope } = await requireProject(projectId);
  try {
    const datasetId = await resolveDatasetTarget(scope, formData);
    const res = await addTracesFromPattern({ db, traces: traceStore }, scope, datasetId, patternId);
    revalidatePath(`/projects/${projectId}/datasets`);
    revalidatePath(`/projects/${projectId}/datasets/${datasetId}`);
    if (res.version === null)
      return ok(
        res.skipped > 0
          ? `All ${res.skipped} failing traces are already in the dataset.`
          : "This pattern has no failing traces to add.",
      );
    return ok(
      `Added ${res.added} trace(s) as version ${res.version}${res.skipped ? `; ${res.skipped} already present` : ""}.`,
    );
  } catch (err) {
    return fail(errorMessage(err));
  }
}

export async function addDatasetItemAction(
  projectId: string,
  datasetId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { scope } = await requireProject(projectId);
  try {
    const { version } = await addItem(db, scope, datasetId, parseItemForm(formData));
    revalidatePath(`/projects/${projectId}/datasets/${datasetId}`);
    revalidatePath(`/projects/${projectId}/datasets`);
    return ok(`Added as version ${version}.`);
  } catch (err) {
    return fail(errorMessage(err));
  }
}

export async function updateDatasetItemAction(
  projectId: string,
  datasetId: string,
  itemId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { scope } = await requireProject(projectId);
  try {
    const { version } = await updateItem(db, scope, datasetId, itemId, parseItemForm(formData));
    revalidatePath(`/projects/${projectId}/datasets/${datasetId}`);
    return ok(`Saved as version ${version}.`);
  } catch (err) {
    return fail(errorMessage(err));
  }
}

export async function removeDatasetItemAction(
  projectId: string,
  datasetId: string,
  itemId: string,
) {
  const { scope } = await requireProject(projectId);
  await removeItem(db, scope, datasetId, itemId);
  revalidatePath(`/projects/${projectId}/datasets/${datasetId}`);
  revalidatePath(`/projects/${projectId}/datasets`);
}

// --- Replay -----------------------------------------------------------------------------------

export type ReplayActionResult = { ok: true; result: ReplayResult } | { ok: false; error: string };

/**
 * Re-runs an LLM span on one of Inspectra's own models. The original output and model are read
 * from the stored span, never from the client.
 */
export async function replaySpanAction(
  projectId: string,
  traceId: string,
  spanId: string,
  request: unknown,
): Promise<ReplayActionResult> {
  const { scope } = await requireProject(projectId);
  const setup = getLlm();
  if (!setup.llm) return { ok: false, error: setup.reason };
  const llm = setup.llm;

  const parsed = replayRequestSchema.safeParse(request);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid messages" };

  const trace = await traceStore.getTrace(scope, traceId);
  const span = trace?.spans.find((s) => s.spanId === spanId && s.kind === "llm");
  if (!span) return { ok: false, error: "LLM span not found." };

  try {
    const result = await replaySpan(llm, {
      ...parsed.data,
      original: span.output,
      recordedModel: span.model,
    });
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Replay failed." };
  }
}
