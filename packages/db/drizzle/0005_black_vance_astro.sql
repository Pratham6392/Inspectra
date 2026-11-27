CREATE TABLE "dataset_items" (
	"project_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"dataset_id" text NOT NULL,
	"version_added" integer NOT NULL,
	"version_removed" integer,
	"input" jsonb NOT NULL,
	"expected_output" jsonb,
	"notes" text DEFAULT '' NOT NULL,
	"source_trace_id" text,
	"source_pattern_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datasets" (
	"project_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"current_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_run_items" (
	"project_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"eval_run_id" text NOT NULL,
	"dataset_item_id" text NOT NULL,
	"trial_index" integer NOT NULL,
	"trace_id" text,
	"passed" boolean,
	"latency_ms" integer,
	"cost_usd" double precision,
	"grader_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"graded_at" timestamp with time zone,
	CONSTRAINT "eval_run_items_status_ck" CHECK ("eval_run_items"."status" in ('pending', 'graded', 'error'))
);
--> statement-breakpoint
CREATE TABLE "eval_runs" (
	"project_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"dataset_id" text NOT NULL,
	"dataset_version" integer NOT NULL,
	"name" text NOT NULL,
	"version_tag" text,
	"trials_per_item" integer DEFAULT 1 NOT NULL,
	"judge_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"code_checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"summary_metrics" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "eval_runs_status_ck" CHECK ("eval_runs"."status" in ('running', 'completed', 'failed')),
	CONSTRAINT "eval_runs_trials_ck" CHECK ("eval_runs"."trials_per_item" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "human_annotations" (
	"project_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"trace_id" text NOT NULL,
	"judge_id" text,
	"failed" boolean NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "human_annotations_trace_judge_uq" UNIQUE NULLS NOT DISTINCT("project_id","trace_id","judge_id")
);
--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "kind" text DEFAULT 'llm' NOT NULL;--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "code_config" jsonb;--> statement-breakpoint
ALTER TABLE "dataset_items" ADD CONSTRAINT "dataset_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_items" ADD CONSTRAINT "dataset_items_dataset_id_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_items" ADD CONSTRAINT "dataset_items_source_pattern_id_patterns_id_fk" FOREIGN KEY ("source_pattern_id") REFERENCES "public"."patterns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datasets" ADD CONSTRAINT "datasets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run_items" ADD CONSTRAINT "eval_run_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run_items" ADD CONSTRAINT "eval_run_items_eval_run_id_eval_runs_id_fk" FOREIGN KEY ("eval_run_id") REFERENCES "public"."eval_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run_items" ADD CONSTRAINT "eval_run_items_dataset_item_id_dataset_items_id_fk" FOREIGN KEY ("dataset_item_id") REFERENCES "public"."dataset_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_dataset_id_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_annotations" ADD CONSTRAINT "human_annotations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_annotations" ADD CONSTRAINT "human_annotations_judge_id_judges_id_fk" FOREIGN KEY ("judge_id") REFERENCES "public"."judges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_annotations" ADD CONSTRAINT "human_annotations_trace_fk" FOREIGN KEY ("project_id","trace_id") REFERENCES "public"."traces"("project_id","trace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dataset_items_dataset_version_idx" ON "dataset_items" USING btree ("project_id","dataset_id","version_added");--> statement-breakpoint
CREATE INDEX "dataset_items_source_trace_idx" ON "dataset_items" USING btree ("project_id","source_trace_id") WHERE "dataset_items"."source_trace_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "datasets_project_name_uq" ON "datasets" USING btree ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_run_items_trial_uq" ON "eval_run_items" USING btree ("project_id","eval_run_id","dataset_item_id","trial_index");--> statement-breakpoint
CREATE INDEX "eval_run_items_run_status_idx" ON "eval_run_items" USING btree ("project_id","eval_run_id","status");--> statement-breakpoint
CREATE INDEX "eval_runs_project_created_idx" ON "eval_runs" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "eval_runs_project_dataset_idx" ON "eval_runs" USING btree ("project_id","dataset_id");--> statement-breakpoint
CREATE INDEX "human_annotations_project_judge_idx" ON "human_annotations" USING btree ("project_id","judge_id");