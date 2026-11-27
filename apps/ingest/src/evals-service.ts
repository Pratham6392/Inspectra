import type { ProjectScope } from "@inspectra/core";
import type { Database } from "@inspectra/db";
import {
  type CreateRunInput,
  compareRuns,
  createDataset,
  createRun,
  type DatasetItemInput,
  type DatasetItemRow,
  type DatasetRow,
  type EvalRunItemRow,
  type EvalRunRow,
  getDataset,
  getRun,
  insertItems,
  itemsAtVersion,
  type RegisterTrialInput,
  type RunComparison,
  registerTrial,
  withNextVersion,
} from "@inspectra/evals";

/**
 * What the dataset and eval routes need, as one interface so route tests can pass a fake.
 * The real implementation is a thin binding of `@inspectra/evals` to a database.
 */
export interface EvalsService {
  getDataset(
    scope: ProjectScope,
    nameOrId: string,
  ): Promise<{ dataset: DatasetRow; items: DatasetItemRow[] } | null>;
  createDataset(
    scope: ProjectScope,
    input: { name: string; description?: string },
  ): Promise<DatasetRow>;
  addItems(
    scope: ProjectScope,
    datasetId: string,
    items: DatasetItemInput[],
  ): Promise<{ version: number; items: DatasetItemRow[] }>;
  createRun(scope: ProjectScope, input: CreateRunInput): Promise<EvalRunRow>;
  registerTrial(
    scope: ProjectScope,
    runId: string,
    input: RegisterTrialInput,
  ): Promise<EvalRunItemRow>;
  getRun(
    scope: ProjectScope,
    runId: string,
  ): Promise<{ run: EvalRunRow; items: EvalRunItemRow[] } | null>;
  compareRuns(scope: ProjectScope, baselineId: string, candidateId: string): Promise<RunComparison>;
}

export function createEvalsService(db: Database): EvalsService {
  return {
    async getDataset(scope, nameOrId) {
      const dataset = await getDataset(db, scope, nameOrId);
      if (!dataset) return null;
      return {
        dataset,
        items: await itemsAtVersion(db, scope, dataset.id, dataset.currentVersion),
      };
    },
    createDataset: (scope, input) => createDataset(db, scope, input),
    async addItems(scope, datasetId, items) {
      // One version for the whole batch, so an SDK upload is a single dataset change.
      const { version, result } = await withNextVersion(db, scope, datasetId, (tx, v) =>
        insertItems(tx, scope, datasetId, v, items),
      );
      return { version, items: result };
    },
    createRun: (scope, input) => createRun(db, scope, input),
    registerTrial: (scope, runId, input) => registerTrial(db, scope, runId, input),
    getRun: (scope, runId) => getRun(db, scope, runId),
    compareRuns: (scope, baselineId, candidateId) =>
      compareRuns(db, scope, baselineId, candidateId),
  };
}
