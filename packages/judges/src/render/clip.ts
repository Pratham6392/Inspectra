/** Keeps the head and tail of long text; the middle is replaced by a marker the format note explains. */
export function headTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = Math.max(0, max);
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  const removed = text.length - head - tail;
  return `${text.slice(0, head)} …[${removed} chars clipped]… ${tail > 0 ? text.slice(-tail) : ""}`;
}

/** Whitespace-normalised form used for duplicate detection and quote checks. */
export const normaliseWhitespace = (text: string): string => text.replace(/\s+/g, " ").trim();
