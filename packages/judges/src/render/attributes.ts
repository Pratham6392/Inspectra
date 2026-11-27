import { spanMetadata as coreSpanMetadata, type Span, spanToolName } from "@inspectra/core";

const EXCEPTION_KEYS = ["exception.type", "exception.message"];

const asString = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  return typeof v === "string" ? v : JSON.stringify(v);
};

/** `metadata.*` attributes, shared with trigger facts so judges and triggers read the same keys. */
export const spanMetadata = (span: Span): Map<string, string> => coreSpanMetadata(span.attributes);

export const toolName = (span: Span): string | null => spanToolName(span.attributes);

/** Exception text recorded as attributes, when it adds to the status message. */
export function exceptionText(span: Span): string | null {
  const parts = EXCEPTION_KEYS.map((k) => asString(span.attributes[k])).filter(
    (v): v is string => !!v,
  );
  const text = parts.join(": ");
  if (!text || span.statusMessage?.includes(parts.at(-1) ?? text)) return null;
  return text;
}
