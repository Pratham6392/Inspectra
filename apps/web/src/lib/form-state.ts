/** What a form action hands back to its `useActionState` form. */
export interface FormState {
  error: string | null;
  message: string | null;
}

export const EMPTY_FORM_STATE: FormState = { error: null, message: null };

/** Parses a JSON textarea; a value that is not JSON is kept as plain text. */
export function parseJsonOrText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Pretty JSON for prefilling an editor; strings are shown as-is. */
export function toEditorText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
