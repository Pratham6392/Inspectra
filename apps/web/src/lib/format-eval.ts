/** A rate in [0, 1] as a percentage; null (nothing graded) shows as "n/a". */
export function formatRate(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined) return "n/a";
  return `${(rate * 100).toFixed(digits)}%`;
}

/** A signed difference in percentage points. */
export function formatRateDelta(delta: number | null): string {
  if (delta === null) return "n/a";
  const pp = delta * 100;
  return `${pp > 0 ? "+" : ""}${pp.toFixed(1)} pp`;
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined) return "n/a";
  return value.toFixed(digits);
}

export function formatPValue(p: number): string {
  if (p < 0.001) return "< 0.001";
  return p.toFixed(3);
}

/** Short preview of a JSON-ish value for tables. */
export function previewValue(value: unknown, max = 120): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
