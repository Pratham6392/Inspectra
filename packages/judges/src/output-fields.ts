import { z } from "zod";

/**
 * Judge configuration that users edit: custom output fields and failure categories.
 * Validated here once so the web forms, the API and the schema builder agree on the rules.
 */

export const MAX_OUTPUT_FIELDS = 10;
export const MAX_CATEGORIES = 12;
export const MAX_ENUM_OPTIONS = 20;

/** Keys the judgement schema already uses; a custom field with these names would be confusing. */
export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set([
  "evidence",
  "reason",
  "verdict",
  "category",
  "severity",
  "summary",
  "data",
  "failed",
  "span",
  "quote",
  "id",
]);

/** Ids the schema adds to every judge's category enum. */
export const BUILT_IN_CATEGORY_IDS: readonly string[] = ["other", "none"];

const fieldName = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,39}$/,
    "use lowercase letters, digits and _ (max 40, start with a letter)",
  )
  .refine((name) => !RESERVED_FIELD_NAMES.has(name), "this name is reserved");

const optionLabel = z.string().trim().min(1).max(60);

export const outputFieldSchema = z
  .object({
    name: fieldName,
    type: z.enum(["string", "number", "boolean", "enum"]),
    description: z.string().trim().max(500).default(""),
    options: z.array(optionLabel).optional(),
  })
  .superRefine((field, ctx) => {
    if (field.type !== "enum") {
      if (field.options && field.options.length > 0)
        ctx.addIssue({
          code: "custom",
          path: ["options"],
          message: "only enum fields take options",
        });
      return;
    }
    const options = field.options ?? [];
    if (options.length < 1 || options.length > MAX_ENUM_OPTIONS)
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: `an enum field needs 1 to ${MAX_ENUM_OPTIONS} options`,
      });
    if (new Set(options).size !== options.length)
      ctx.addIssue({ code: "custom", path: ["options"], message: "options must be unique" });
  });

export type OutputField = z.infer<typeof outputFieldSchema>;

export const outputFieldsSchema = z
  .array(outputFieldSchema)
  .max(MAX_OUTPUT_FIELDS)
  .refine(
    (fields) => new Set(fields.map((f) => f.name)).size === fields.length,
    "field names must be unique",
  );

export const categorySchema = z.object({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,39}$/, "use a lowercase slug (letters, digits, - and _)")
    .refine((id) => !BUILT_IN_CATEGORY_IDS.includes(id), "this id is built in"),
  /** What belongs in this category. */
  what: z.string().trim().min(1).max(500),
  /** Near misses that do not belong here; sharpens the boundary for the judge. */
  notFor: z.string().trim().max(500).default(""),
});

export type CategoryConfig = z.infer<typeof categorySchema>;

export const categoriesSchema = z
  .array(categorySchema)
  .max(MAX_CATEGORIES)
  .refine(
    (cats) => new Set(cats.map((c) => c.id)).size === cats.length,
    "category ids must be unique",
  );
