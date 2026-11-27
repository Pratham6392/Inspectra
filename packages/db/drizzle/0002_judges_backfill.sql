-- Backfills for the judges v2 columns. Written to be safe to run more than once.

-- Every existing judge gets a v1 snapshot of what it asks today.
INSERT INTO "judge_versions" ("judge_id", "version", "project_id", "prompt", "categories", "output_fields", "created_at")
SELECT "id", "version", "project_id", "prompt", "categories", "output_fields", "created_at"
FROM "judges"
ON CONFLICT ("judge_id", "version") DO NOTHING;
--> statement-breakpoint

-- Old findings only knew failed/passed. The column default is 'fail', so only passes need fixing.
-- Restricted to verdict = 'fail' so a re-run never overwrites a newer 'unclear' or 'error'.
UPDATE "findings" SET "verdict" = 'pass' WHERE "failed" = false AND "verdict" = 'fail';
