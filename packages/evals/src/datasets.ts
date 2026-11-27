import { NotFoundError, newId, type ProjectScope, ValidationError } from "@inspectra/core";
import { type Database, datasetItems, datasets } from "@inspectra/db";
import { and, asc, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { expectedOutputSchema } from "./expected-output";

export type DatasetRow = typeof datasets.$inferSelect;
export type DatasetItemRow = typeof datasetItems.$inferSelect;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const datasetNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(120, "Name is at most 120 characters");

export const datasetItemInputSchema = z.object({
  input: z.unknown().refine((v) => v !== undefined, "input is required"),
  expectedOutput: expectedOutputSchema.nullable().optional(),
  notes: z.string().max(4_000).default(""),
  sourceTraceId: z.string().min(1).nullable().optional(),
  sourcePatternId: z.string().min(1).nullable().optional(),
});
export type DatasetItemInput = z.input<typeof datasetItemInputSchema>;

/** Rows visible at version v: added at or before v and not yet removed at v. */
export const visibleAt = (version: number) =>
  and(
    lte(datasetItems.versionAdded, version),
    or(isNull(datasetItems.versionRemoved), gt(datasetItems.versionRemoved, version)),
  );

const scoped = (scope: ProjectScope, datasetId: string) =>
  and(eq(datasets.projectId, scope.projectId), eq(datasets.id, datasetId));

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export async function createDataset(
  db: Database,
  scope: ProjectScope,
  input: { name: string; description?: string },
): Promise<DatasetRow> {
  const name = datasetNameSchema.parse(input.name);
  try {
    const [row] = await db
      .insert(datasets)
      .values({
        id: newId("ds"),
        projectId: scope.projectId,
        name,
        description: input.description ?? "",
      })
      .returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  } catch (err) {
    if (isUniqueViolation(err))
      throw new ValidationError(`A dataset named "${name}" already exists.`);
    throw err;
  }
}

export async function renameDataset(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
  name: string,
): Promise<void> {
  const parsed = datasetNameSchema.parse(name);
  try {
    const updated = await db
      .update(datasets)
      .set({ name: parsed, updatedAt: new Date() })
      .where(scoped(scope, datasetId))
      .returning({ id: datasets.id });
    if (updated.length === 0) throw new NotFoundError("Dataset not found");
  } catch (err) {
    if (isUniqueViolation(err))
      throw new ValidationError(`A dataset named "${parsed}" already exists.`);
    throw err;
  }
}

export async function deleteDataset(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
): Promise<void> {
  const deleted = await db
    .delete(datasets)
    .where(scoped(scope, datasetId))
    .returning({ id: datasets.id });
  if (deleted.length === 0) throw new NotFoundError("Dataset not found");
}

export interface DatasetSummary extends DatasetRow {
  /** Items visible at current_version. */
  itemCount: number;
}

export async function listDatasets(db: Database, scope: ProjectScope): Promise<DatasetSummary[]> {
  const rows = await db
    .select({
      dataset: datasets,
      itemCount: sql<number>`count(${datasetItems.id})::int`,
    })
    .from(datasets)
    .leftJoin(
      datasetItems,
      and(
        eq(datasetItems.projectId, datasets.projectId),
        eq(datasetItems.datasetId, datasets.id),
        lte(datasetItems.versionAdded, datasets.currentVersion),
        or(
          isNull(datasetItems.versionRemoved),
          gt(datasetItems.versionRemoved, datasets.currentVersion),
        ),
      ),
    )
    .where(eq(datasets.projectId, scope.projectId))
    .groupBy(datasets.id)
    .orderBy(desc(datasets.updatedAt));
  return rows.map((r) => ({ ...r.dataset, itemCount: r.itemCount }));
}

/** By id first, then by exact name (names are unique per project). */
export async function getDataset(
  db: Database,
  scope: ProjectScope,
  idOrName: string,
): Promise<DatasetRow | null> {
  const [byId] = await db.select().from(datasets).where(scoped(scope, idOrName)).limit(1);
  if (byId) return byId;
  const [byName] = await db
    .select()
    .from(datasets)
    .where(and(eq(datasets.projectId, scope.projectId), eq(datasets.name, idOrName)))
    .limit(1);
  return byName ?? null;
}

export async function itemsAtVersion(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
  version: number,
): Promise<DatasetItemRow[]> {
  return db
    .select()
    .from(datasetItems)
    .where(
      and(
        eq(datasetItems.projectId, scope.projectId),
        eq(datasetItems.datasetId, datasetId),
        visibleAt(version),
      ),
    )
    .orderBy(asc(datasetItems.versionAdded), asc(datasetItems.createdAt), asc(datasetItems.id));
}

/**
 * Runs `change` with the dataset row locked and the next version number, then bumps
 * current_version. The lock serialises concurrent edits so each gets its own version.
 */
export async function withNextVersion<T>(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
  change: (tx: Tx, nextVersion: number) => Promise<T>,
): Promise<{ version: number; result: T }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ currentVersion: datasets.currentVersion })
      .from(datasets)
      .where(scoped(scope, datasetId))
      .for("update")
      .limit(1);
    if (!row) throw new NotFoundError("Dataset not found");
    const version = row.currentVersion + 1;
    const result = await change(tx, version);
    await tx
      .update(datasets)
      .set({ currentVersion: version, updatedAt: new Date() })
      .where(scoped(scope, datasetId));
    return { version, result };
  });
}

function itemValues(
  scope: ProjectScope,
  datasetId: string,
  version: number,
  input: z.output<typeof datasetItemInputSchema>,
) {
  return {
    id: newId("dsi"),
    projectId: scope.projectId,
    datasetId,
    versionAdded: version,
    input: input.input,
    expectedOutput: input.expectedOutput ?? null,
    notes: input.notes,
    sourceTraceId: input.sourceTraceId ?? null,
    sourcePatternId: input.sourcePatternId ?? null,
  };
}

/** Inserts items at `version` inside an open transaction. */
export async function insertItems(
  tx: Tx,
  scope: ProjectScope,
  datasetId: string,
  version: number,
  inputs: DatasetItemInput[],
): Promise<DatasetItemRow[]> {
  if (inputs.length === 0) return [];
  const values = inputs.map((i) =>
    itemValues(scope, datasetId, version, datasetItemInputSchema.parse(i)),
  );
  return tx.insert(datasetItems).values(values).returning();
}

export async function addItem(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
  input: DatasetItemInput,
): Promise<{ version: number; item: DatasetItemRow }> {
  datasetItemInputSchema.parse(input);
  const { version, result } = await withNextVersion(db, scope, datasetId, async (tx, v) => {
    const [item] = await insertItems(tx, scope, datasetId, v, [input]);
    return item as DatasetItemRow;
  });
  return { version, item: result };
}

/** Marks a live item removed at `version`; NotFoundError when it is not live in this dataset. */
async function retireItem(
  tx: Tx,
  scope: ProjectScope,
  datasetId: string,
  itemId: string,
  version: number,
): Promise<DatasetItemRow> {
  const [old] = await tx
    .update(datasetItems)
    .set({ versionRemoved: version })
    .where(
      and(
        eq(datasetItems.projectId, scope.projectId),
        eq(datasetItems.datasetId, datasetId),
        eq(datasetItems.id, itemId),
        isNull(datasetItems.versionRemoved),
      ),
    )
    .returning();
  if (!old) throw new NotFoundError("Dataset item not found");
  return old;
}

export async function removeItem(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
  itemId: string,
): Promise<{ version: number }> {
  const { version } = await withNextVersion(db, scope, datasetId, (tx, v) =>
    retireItem(tx, scope, datasetId, itemId, v),
  );
  return { version };
}

/**
 * An edit is a remove plus an add in one version, so older versions still return the old row.
 * Fields left out of `patch` keep their previous values.
 */
export async function updateItem(
  db: Database,
  scope: ProjectScope,
  datasetId: string,
  itemId: string,
  patch: Partial<DatasetItemInput>,
): Promise<{ version: number; item: DatasetItemRow }> {
  const { version, result } = await withNextVersion(db, scope, datasetId, async (tx, v) => {
    const old = await retireItem(tx, scope, datasetId, itemId, v);
    const [item] = await insertItems(tx, scope, datasetId, v, [
      {
        input: "input" in patch ? patch.input : old.input,
        expectedOutput:
          "expectedOutput" in patch
            ? patch.expectedOutput
            : (old.expectedOutput as DatasetItemInput["expectedOutput"]),
        notes: patch.notes ?? old.notes,
        sourceTraceId: old.sourceTraceId,
        sourcePatternId: old.sourcePatternId,
      },
    ]);
    return item as DatasetItemRow;
  });
  return { version, item: result };
}
