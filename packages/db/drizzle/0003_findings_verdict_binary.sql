-- Judges are strictly binary: every graded finding is 'pass' or 'fail' ('error' = the judge
-- could not run, not a grade). Safe to run more than once. The CHECK constraint that keeps
-- verdict and failed in step is added by the next (generated) migration, after this backfill.

-- 'unclear' meant the decisive part of the trace was missing; under the binary rule that passes.
UPDATE "findings" SET "verdict" = 'pass', "failed" = false WHERE "verdict" = 'unclear';
--> statement-breakpoint

-- A writer that omitted verdict got the column default 'fail', and 0002 only repaired rows that
-- existed when it ran. `failed` was always written explicitly, so it is the source of truth.
UPDATE "findings"
SET "verdict" = CASE WHEN "failed" THEN 'fail' ELSE 'pass' END
WHERE "verdict" IN ('pass', 'fail') AND "failed" <> ("verdict" = 'fail');
--> statement-breakpoint

-- Anything else is not a verdict this schema knows; treat it as a judge error, never a grade.
UPDATE "findings" SET "verdict" = 'error', "failed" = false
WHERE "verdict" NOT IN ('pass', 'fail', 'error');
