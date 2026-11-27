import { APICallError, type LanguageModelUsage, NoObjectGeneratedError } from "ai";

/** Test-only builders for the errors the AI SDK throws. Not exported from the package. */

export function apiError(
  statusCode: number | undefined,
  message: string,
  extra: { body?: string; headers?: Record<string, string> } = {},
): APICallError {
  return new APICallError({
    message,
    url: "https://provider.test/v1/generate",
    requestBodyValues: {},
    statusCode,
    responseBody: extra.body,
    responseHeaders: extra.headers,
  });
}

export function sdkUsage(input: number, output: number, reasoning = 0): LanguageModelUsage {
  return {
    inputTokens: input,
    inputTokenDetails: { noCacheTokens: input, cacheReadTokens: 0, cacheWriteTokens: 0 },
    outputTokens: output,
    outputTokenDetails: { textTokens: output - reasoning, reasoningTokens: reasoning },
    totalTokens: input + output,
  };
}

export function invalidOutput(
  text: string,
  problem = "verdict: expected boolean",
): NoObjectGeneratedError {
  return new NoObjectGeneratedError({
    message: "No object generated: response did not match schema.",
    cause: new Error(problem),
    text,
    response: { id: "r1", timestamp: new Date(0), modelId: "model-a" },
    usage: sdkUsage(100, 20),
    finishReason: "stop",
  });
}
