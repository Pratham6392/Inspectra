import { NotFoundError } from "@inspectra/core";
import { expectedOutputSchema } from "@inspectra/evals";
import type { Hono } from "hono";
import { z } from "zod";
import type { EvalsService } from "../evals-service";
import { jsonBodyLimit, type ResolveKey, readJson, requireScope } from "../http";
import { datasetItemJson, datasetJson } from "./serialize";

export interface DatasetRouteDeps {
  evals: EvalsService;
  resolveKey: ResolveKey;
  maxJsonBytes: number;
}

const createDatasetBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(4_000).optional(),
});

const addItemsBody = z.object({
  items: z
    .array(
      z.object({
        input: z.unknown().refine((v) => v !== undefined, "input is required"),
        expected_output: expectedOutputSchema.nullable().optional(),
        notes: z.string().max(4_000).optional(),
      }),
    )
    .min(1)
    .max(500),
});

export function registerDatasetRoutes(app: Hono, deps: DatasetRouteDeps) {
  const limit = jsonBodyLimit(deps.maxJsonBytes);

  /** Metadata plus the items live at the current version (what an eval run would use). */
  app.get("/v1/datasets/:nameOrId", async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const found = await deps.evals.getDataset(scope, c.req.param("nameOrId"));
    if (!found) throw new NotFoundError("Dataset not found");
    return c.json({ ...datasetJson(found.dataset), items: found.items.map(datasetItemJson) });
  });

  app.post("/v1/datasets", limit, async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const body = createDatasetBody.parse(await readJson(c));
    const dataset = await deps.evals.createDataset(scope, body);
    return c.json(datasetJson(dataset), 201);
  });

  /** Adds a batch of items as one new dataset version. */
  app.post("/v1/datasets/:nameOrId/items", limit, async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const body = addItemsBody.parse(await readJson(c));
    const found = await deps.evals.getDataset(scope, c.req.param("nameOrId"));
    if (!found) throw new NotFoundError("Dataset not found");
    const { version, items } = await deps.evals.addItems(
      scope,
      found.dataset.id,
      body.items.map((i) => ({
        input: i.input,
        expectedOutput: i.expected_output ?? null,
        notes: i.notes ?? "",
      })),
    );
    return c.json({ version, items: items.map(datasetItemJson) }, 201);
  });
}
