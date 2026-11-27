/**
 * Approximate USD prices per 1M tokens, matched by the longest model-name prefix.
 * Prices change often: treat these as defaults and update them here.
 * Spans that carry their own cost (`llm.cost.total`) skip this table.
 */
const PRICES: { prefix: string; input: number; output: number }[] = [
  { prefix: "gpt-4o-mini", input: 0.15, output: 0.6 },
  { prefix: "gpt-4o", input: 2.5, output: 10 },
  { prefix: "gpt-4.1-nano", input: 0.1, output: 0.4 },
  { prefix: "gpt-4.1-mini", input: 0.4, output: 1.6 },
  { prefix: "gpt-4.1", input: 2, output: 8 },
  { prefix: "o4-mini", input: 1.1, output: 4.4 },
  { prefix: "claude-3-5-haiku", input: 0.8, output: 4 },
  { prefix: "claude-haiku", input: 1, output: 5 },
  { prefix: "claude-sonnet", input: 3, output: 15 },
  { prefix: "claude-3-7-sonnet", input: 3, output: 15 },
  { prefix: "claude-opus", input: 15, output: 75 },
  { prefix: "gemini-2.0-flash", input: 0.1, output: 0.4 },
  { prefix: "gemini-2.5-flash-lite", input: 0.1, output: 0.4 },
  { prefix: "gemini-2.5-flash", input: 0.3, output: 2.5 },
  { prefix: "gemini-2.5-pro", input: 1.25, output: 10 },
].sort((a, b) => b.prefix.length - a.prefix.length);

export function estimateCost(
  model: string | null,
  inputTokens: number | null,
  outputTokens: number | null,
): number | null {
  if (!model || (inputTokens === null && outputTokens === null)) return null;
  const name = model.toLowerCase().replace(/^models\//, "");
  const price = PRICES.find((p) => name.startsWith(p.prefix));
  if (!price) return null;
  return ((inputTokens ?? 0) * price.input + (outputTokens ?? 0) * price.output) / 1_000_000;
}
