CREATE TABLE "judge_versions" (
	"judge_id" text NOT NULL,
	"version" integer NOT NULL,
	"project_id" text NOT NULL,
	"prompt" text NOT NULL,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "judge_versions_judge_id_version_pk" PRIMARY KEY("judge_id","version")
);
--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "verdict" text DEFAULT 'fail' NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "judge_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "category" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "evidence" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "data" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "error" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "input_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "output_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "reasoning_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN "cost" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "template" text;--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "categories" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "output_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "judges" ADD COLUMN "trigger_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "traces" ADD COLUMN "eval_run_id" text;--> statement-breakpoint
ALTER TABLE "traces" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "judge_versions" ADD CONSTRAINT "judge_versions_judge_id_judges_id_fk" FOREIGN KEY ("judge_id") REFERENCES "public"."judges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judge_versions" ADD CONSTRAINT "judge_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "judge_versions_project_idx" ON "judge_versions" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "traces_project_eval_run_idx" ON "traces" USING btree ("project_id","eval_run_id") WHERE "traces"."eval_run_id" is not null;