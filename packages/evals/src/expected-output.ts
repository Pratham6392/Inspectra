import type { ExpectedOutput } from "@inspectra/core";
import { z } from "zod";

/**
 * zod for `ExpectedOutput` lives here, not in core, because core stays dependency-free.
 * Both object shapes are strict so a typo such as `must_contains` is rejected instead of
 * silently turning into an expectation that checks nothing.
 */

const nonEmptyStrings = z.array(z.string().min(1)).max(100);

export const structuredExpectationSchema = z
  .object({
    required_tool: z.string().min(1).optional(),
    must_contain: nonEmptyStrings.optional(),
    must_not_contain: nonEmptyStrings.optional(),
    max_latency_ms: z.number().int().positive().optional(),
  })
  .strict()
  // An empty object would pass every trial; make "no expectation" an explicit null instead.
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "a structured expectation needs at least one field",
  });

export const exactExpectationSchema = z
  .object({
    // JSON has no undefined, so a missing key is the only way to get one here.
    exact: z.unknown().refine((value) => value !== undefined, { message: "exact is required" }),
  })
  .strict();

export const expectedOutputSchema = z.union([
  z.null(),
  exactExpectationSchema,
  structuredExpectationSchema,
]);

// Compile-time guard: the schema's output must stay assignable to the core type.
const _expectedOutputMatchesCore: z.ZodType<ExpectedOutput> = expectedOutputSchema;
void _expectedOutputMatchesCore;

export function parseExpectedOutput(input: unknown): ExpectedOutput {
  return expectedOutputSchema.parse(input);
}
