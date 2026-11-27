-- dataset_items.(project_id, source_trace_id) -> traces. Hand-written because drizzle cannot
-- express ON DELETE SET NULL (column list): project_id is part of the key and must stay set
-- when the source trace is deleted (retention); only the link is cleared. Needs Postgres 15+.
DO $$ BEGIN
  ALTER TABLE "dataset_items" ADD CONSTRAINT "dataset_items_source_trace_fk"
    FOREIGN KEY ("project_id", "source_trace_id")
    REFERENCES "public"."traces" ("project_id", "trace_id")
    ON DELETE SET NULL ("source_trace_id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
