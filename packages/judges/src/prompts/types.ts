/**
 * Shapes the prompt builders need. Kept local and structural so the prompts stay pure
 * and do not depend on how judges are stored.
 */

/** One failure category a judge can assign. `notFor` keeps neighbouring categories apart. */
export interface JudgeCategory {
  id: string;
  what: string;
  notFor: string;
}

export type JudgeOutputFieldType = "string" | "number" | "boolean" | "enum";

/** A user-defined field the judge fills in alongside the verdict. */
export interface JudgeOutputField {
  name: string;
  type: JudgeOutputFieldType;
  description: string;
  options?: readonly string[];
}

/** Category ids every judge gets in addition to its own. */
export const OTHER_CATEGORY_ID = "other";
export const NONE_CATEGORY_ID = "none";
