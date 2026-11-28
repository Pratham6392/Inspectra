/**
 * Judges cite steps as `[3]`, `[2, 3]` or `[2-4]` (the numbers from `orderSpans`). This splits
 * judge text into plain pieces and cited step numbers, so a UI can link each number to its step.
 */

export type CitationSegment = { kind: "text"; text: string } | { kind: "step"; n: number };

/** Brackets holding only step numbers separated by commas or dashes. */
const CITATION = /\[(\d+(?:\s*[,–-]\s*\d+)*)\]/g;
const NUMBER = /\d+/g;

export function splitCitations(text: string): CitationSegment[] {
  const out: CitationSegment[] = [];
  const pushText = (value: string) => {
    if (!value) return;
    const prev = out.at(-1);
    if (prev?.kind === "text") prev.text += value;
    else out.push({ kind: "text", text: value });
  };

  let last = 0;
  for (const match of text.matchAll(CITATION)) {
    const start = match.index ?? 0;
    pushText(text.slice(last, start));
    const body = match[1] ?? "";
    pushText("[");
    let inner = 0;
    for (const num of body.matchAll(NUMBER)) {
      const at = num.index ?? 0;
      pushText(body.slice(inner, at));
      out.push({ kind: "step", n: Number(num[0]) });
      inner = at + num[0].length;
    }
    pushText(body.slice(inner));
    pushText("]");
    last = start + match[0].length;
  }
  pushText(text.slice(last));
  return out;
}
