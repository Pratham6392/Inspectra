import { NotFoundError, type ProjectScope, type TraceDetail } from "@inspectra/core";
import { type Database, datasetItems, findings, patternHits, patterns } from "@inspectra/db";
import type { TraceStore } from "@inspectra/storage";
import { and, eq, isNotNull } from "drizzle-orm";
import {
  type DatasetItemInput,
  type DatasetItemRow,
  datasetItemInputSchema,
  insertItems,
  visibleAt,
  withNextVersion,
} from "./datasets";

export interface FromTraceDeps {
  db: Database;
  traces: Pick<TraceStore, "getTrace">;
}

/** The run's input: the root span's input, parsed as JSON when it is JSON. */
export function rootInput(trace: TraceDetail): unknown {
  const roots = trace.spans.filter((s) => s.parentSpanId === null);
  const root = (roots.length > 0 ? roots : trace.spans)
    .slice()
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime())[0];
  const raw = root?.input ?? trace.inputPreview ?? null;
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function loadTrace(deps: FromTraceDeps, scope: ProjectScope, traceId: string) {
  const trace = await deps.traces.getTrace(scope, traceId);
  if (!trace) throw new NotFoundError("Trace not found");
  return trace;
}

export async function createItemFromTrace(
  deps: FromTraceDeps,
  scope: ProjectScope,
  datasetId: string,
  traceId: string,
  options: Pick<DatasetItemInput, "expectedOutput" | "notes" | "sourcePatternId"> = {},
): Promise<{ version: number; item: DatasetItemRow }> {
  const trace = await loadTrace(deps, scope, traceId);
  const input: DatasetItemInput = {
    input: rootInput(trace),
    expectedOutput: options.expectedOutput ?? null,
    notes: options.notes ?? "",
    sourceTraceId: traceId,
    sourcePatternId: options.sourcePatternId ?? null,
  };
  datasetItemInputSchema.parse(input);
  const { version, result } = await withNextVersion(deps.db, scope, datasetId, async (tx, v) => {
    const [item] = await insertItems(tx, scope, datasetId, v, [input]);
    return item as DatasetItemRow;
  });
  return { version, item: result };
}

/**
 * Adds every failing trace of a pattern as one new dataset version. Traces already in the
 * dataset at its current version are skipped; nothing to add leaves the version unchanged.
 */
export async function addTracesFromPattern(
  deps: FromTraceDeps,
  scope: ProjectScope,
  datasetId: string,
  patternId: string,
): Promise<{ version: number | null; added: number; skipped: number }> {
  const [pattern] = await deps.db
    .select({ id: patterns.id })
    .from(patterns)
    .where(and(eq(patterns.projectId, scope.projectId), eq(patterns.id, patternId)))
    .limit(1);
  if (!pattern) throw new NotFoundError("Pattern not found");

  const hits = await deps.db
    .selectDistinct({ traceId: findings.traceId })
    .from(patternHits)
    .innerJoin(findings, eq(findings.id, patternHits.findingId))
    .where(
      and(
        eq(patternHits.patternId, patternId),
        eq(findings.projectId, scope.projectId),
        eq(findings.verdict, "fail"),
      ),
    );
  const traceIds = hits.map((h) => h.traceId);
  if (traceIds.length === 0) return { version: null, added: 0, skipped: 0 };

  // Load traces outside the transaction; the dedupe check runs under the lock below.
  const loaded = await Promise.all(traceIds.map((id) => deps.traces.getTrace(scope, id)));
  const candidates = loaded.filter((t): t is TraceDetail => t !== null);

  let added = 0;
  const { version } = await withNextVersion(deps.db, scope, datasetId, async (tx, v) => {
    const existing = await tx
      .select({ traceId: datasetItems.sourceTraceId })
      .from(datasetItems)
      .where(
        and(
          eq(datasetItems.projectId, scope.projectId),
          eq(datasetItems.datasetId, datasetId),
          isNotNull(datasetItems.sourceTraceId),
          visibleAt(v - 1),
        ),
      );
    const present = new Set(existing.map((e) => e.traceId));
    const inputs: DatasetItemInput[] = candidates
      .filter((t) => !present.has(t.traceId))
      .map((t) => ({
        input: rootInput(t),
        expectedOutput: null,
        notes: "",
        sourceTraceId: t.traceId,
        sourcePatternId: patternId,
      }));
    added = inputs.length;
    if (inputs.length === 0) throw new NothingToAdd();
    await insertItems(tx, scope, datasetId, v, inputs);
  }).catch((err) => {
    if (err instanceof NothingToAdd) return { version: null };
    throw err;
  });
  return { version, added, skipped: traceIds.length - added };
}

/** Rolls back the version bump when every trace is already in the dataset. */
class NothingToAdd extends Error {}
