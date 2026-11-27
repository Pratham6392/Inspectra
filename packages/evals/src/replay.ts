import type { LlmTextMessage, LlmUsage, TextLlmClient } from "@inspectra/llm";
import { z } from "zod";

/**
 * LLM span replay: read the conversation a span recorded, let the user edit it, and run it
 * again on one of Inspectra's own models. Parsing is pure; `replaySpan` only calls the client.
 */

export interface RecordedConversation {
  system?: string;
  messages: LlmTextMessage[];
}

const MAX_MESSAGES = 200;
const MAX_CONTENT = 200_000;

/** The edited conversation a replay request carries. Validate it at the HTTP/action edge. */
export const replayRequestSchema = z
  .object({
    system: z.string().max(MAX_CONTENT).optional(),
    messages: z
      .array(
        z
          .object({ role: z.enum(["user", "assistant"]), content: z.string().max(MAX_CONTENT) })
          .strict(),
      )
      .min(1)
      .max(MAX_MESSAGES),
    model: z.string().min(1).max(200).optional(),
  })
  .strict();

export type ReplayRequest = z.infer<typeof replayRequestSchema>;

const SYSTEM_ROLES = new Set(["system", "developer"]);
const ASSISTANT_ROLES = new Set(["assistant", "ai", "model"]);
const TOOL_ROLES = new Set(["tool", "function", "ipython"]);

/**
 * Accepts what instrumentors record as an LLM span's input:
 * - a JSON array of `{role, content}` (OpenInference, or rebuilt from `llm.input_messages.*`);
 * - an OpenAI/Anthropic-style request `{messages: [...], system?}`;
 * - anything else (prose, a bare JSON value) as one user message.
 * System turns are lifted into `system`; tool results become user turns, since a replay runs
 * without the original tools.
 */
export function parseRecordedMessages(spanInput: string | null): RecordedConversation {
  if (spanInput === null || spanInput.trim() === "") return { messages: [] };
  const parsed = parseJson(spanInput);
  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.messages)
      ? parsed.messages
      : null;
  if (!list) {
    const content = typeof parsed === "string" ? parsed : spanInput;
    return { messages: [{ role: "user", content }] };
  }

  const systemParts: string[] = [];
  if (isRecord(parsed) && !Array.isArray(parsed) && parsed.system !== undefined) {
    const text = contentText(parsed.system);
    if (text) systemParts.push(text);
  }
  const messages: LlmTextMessage[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      messages.push({ role: "user", content: item });
      continue;
    }
    if (!isRecord(item)) continue;
    const role = typeof item.role === "string" ? item.role.toLowerCase() : "user";
    const text = messageText(item);
    if (SYSTEM_ROLES.has(role)) {
      if (text) systemParts.push(text);
    } else if (TOOL_ROLES.has(role)) {
      messages.push({ role: "user", content: `Tool result:\n${text}` });
    } else {
      messages.push({ role: ASSISTANT_ROLES.has(role) ? "assistant" : "user", content: text });
    }
  }
  return systemParts.length > 0 ? { system: systemParts.join("\n\n"), messages } : { messages };
}

export interface ReplayInput {
  system?: string;
  messages: LlmTextMessage[];
  /** One of the client's `listModels()`; omitted means the primary model. */
  model?: string;
  /** What the span originally answered, passed through for the side-by-side view. */
  original?: string | null;
  /** The model the span recorded, to tell the user when the replay ran on another one. */
  recordedModel?: string | null;
}

export interface ReplayResult {
  original?: string;
  replayed: string;
  /** The model that actually answered. */
  model: string;
  usage: LlmUsage;
  /** True when the replay ran on a different model than the span recorded, or it recorded none. */
  modelDiffers: boolean;
}

export async function replaySpan(
  llm: Pick<TextLlmClient, "generateText">,
  input: ReplayInput,
): Promise<ReplayResult> {
  if (input.messages.length === 0) throw new Error("replay needs at least one message");
  const result = await llm.generateText({
    system: input.system,
    messages: input.messages,
    task: "replay",
    model: input.model,
  });
  return {
    ...(input.original != null && { original: input.original }),
    replayed: result.text,
    model: result.model,
    usage: result.usage,
    modelDiffers: !input.recordedModel || !sameModel(input.recordedModel, result.model),
  };
}

/** Ignores case and provider path prefixes such as `models/` or `google/`. */
export function sameModel(a: string, b: string): boolean {
  const norm = (m: string) => m.trim().toLowerCase().split("/").at(-1) ?? "";
  return norm(a) === norm(b);
}

// --- helpers -------------------------------------------------------------------------------

function messageText(message: Record<string, unknown>): string {
  const text = contentText(message.content);
  if (text) return text;
  // An assistant turn that only called tools has no text; keep the calls so the turn is not lost.
  const calls = message.tool_calls ?? message.function_call;
  return calls !== undefined ? `Tool call: ${JSON.stringify(calls)}` : "";
}

/** Text of a content field: a string, or the text parts of a multi-part content array. */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (content === null || content === undefined) return "";
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (isRecord(part) && typeof part.text === "string") return part.text;
        return JSON.stringify(part);
      })
      .join("\n");
  }
  return JSON.stringify(content);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
