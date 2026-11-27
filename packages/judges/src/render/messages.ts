/**
 * Unpacks chat-message payloads into one line per message so the judge reads a
 * conversation instead of escaped JSON. Handles the shapes we see in practice:
 * OpenInference arrays rebuilt by packages/otel (`[{role, content}]`), OpenAI chat and
 * Responses items, Anthropic content blocks and Gemini `parts`, including tool calls
 * and tool results. Anything else is returned unchanged.
 */

type Json = unknown;
type Obj = Record<string, Json>;

const isObj = (v: Json): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asText = (v: Json): string =>
  typeof v === "string" ? v : v === undefined ? "" : JSON.stringify(v);

function parseJson(raw: string): Json | undefined {
  const t = raw.trim();
  if (!(t.startsWith("[") || t.startsWith("{"))) return undefined;
  try {
    return JSON.parse(t) as Json;
  } catch {
    return undefined;
  }
}

const looksLikeMessage = (v: Json): v is Obj =>
  isObj(v) &&
  (typeof v.role === "string" ||
    Array.isArray(v.parts) ||
    v.type === "function_call" ||
    v.type === "function_call_output");

/** Finds the list of messages inside a request or response body, if there is one. */
function extractMessages(value: Json): Obj[] | null {
  if (Array.isArray(value)) return value.length > 0 && value.every(looksLikeMessage) ? value : null;
  if (!isObj(value)) return null;
  // OpenAI / Anthropic request bodies, Gemini `contents`, OpenAI Responses `input`.
  for (const key of ["messages", "contents", "input"]) {
    const list = value[key];
    if (Array.isArray(list) && list.length > 0 && list.every(looksLikeMessage)) {
      const system =
        value.system ?? (isObj(value.systemInstruction) ? value.systemInstruction : undefined);
      const head: Obj[] = system !== undefined ? [systemMessage(system)] : [];
      return [...head, ...list];
    }
  }
  // OpenAI chat completion response.
  if (Array.isArray(value.choices)) {
    const msgs = value.choices
      .map((c) => (isObj(c) ? c.message : undefined))
      .filter(looksLikeMessage);
    return msgs.length > 0 ? msgs : null;
  }
  // Gemini generateContent response.
  if (Array.isArray(value.candidates)) {
    const msgs = value.candidates
      .map((c) => (isObj(c) ? c.content : undefined))
      .filter(looksLikeMessage);
    return msgs.length > 0 ? msgs : null;
  }
  // Anthropic message response: `{type:"message", role, content:[…]}`.
  if (looksLikeMessage(value) && ("content" in value || "parts" in value || "tool_calls" in value))
    return [value];
  if (value.type === "message" && Array.isArray(value.content))
    return [{ ...value, role: "assistant" }];
  return null;
}

function systemMessage(system: Json): Obj {
  if (isObj(system) && Array.isArray(system.parts)) return { role: "system", parts: system.parts };
  return { role: "system", content: system };
}

const callLine = (role: string, name: Json, args: Json, id: Json) =>
  `${role} → tool call ${asText(name) || "?"}(${asText(args)})${id ? ` #${asText(id)}` : ""}`;

const resultLine = (name: Json, id: Json, content: Json) =>
  `tool result${name ? ` ${asText(name)}` : ""}${id ? ` #${asText(id)}` : ""}: ${contentText(content)}`;

/** Text of a content field that may be a string or a list of text blocks. */
function contentText(content: Json): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((b) => (isObj(b) && typeof b.text === "string" ? b.text : asText(b)))
      .join("\n");
  return asText(content);
}

/** One rendered line per text block, tool call or tool result of a message. */
function messageLines(m: Obj): string[] {
  const role =
    typeof m.role === "string" ? (m.role === "model" ? "assistant" : m.role) : "assistant";
  const lines: string[] = [];

  if (m.type === "function_call") return [callLine(role, m.name, m.arguments, m.call_id)];
  if (m.type === "function_call_output") return [resultLine(undefined, m.call_id, m.output)];
  if (role === "tool" || role === "function")
    return [resultLine(m.name, m.tool_call_id, m.content)];

  const blocks = Array.isArray(m.content) ? m.content : Array.isArray(m.parts) ? m.parts : null;
  if (blocks) {
    for (const b of blocks) {
      if (typeof b === "string") lines.push(`${role}: ${b}`);
      else if (!isObj(b)) continue;
      else if (typeof b.text === "string") lines.push(`${role}: ${b.text}`);
      else if (b.type === "tool_use") lines.push(callLine(role, b.name, b.input, b.id));
      else if (b.type === "tool_result")
        lines.push(resultLine(undefined, b.tool_use_id, b.content));
      else if (isObj(b.functionCall))
        lines.push(callLine(role, b.functionCall.name, b.functionCall.args, b.functionCall.id));
      else if (isObj(b.functionResponse))
        lines.push(
          resultLine(b.functionResponse.name, b.functionResponse.id, b.functionResponse.response),
        );
      else if (typeof b.thinking === "string") lines.push(`${role} (thinking): ${b.thinking}`);
      else if (typeof b.type === "string" && /image|audio|file|document/.test(b.type))
        lines.push(`${role}: [${b.type}]`);
      else lines.push(`${role}: ${asText(b)}`);
    }
  } else if (m.content !== undefined && m.content !== null && m.content !== "") {
    lines.push(`${role}: ${contentText(m.content)}`);
  }

  if (Array.isArray(m.tool_calls))
    for (const call of m.tool_calls) {
      if (!isObj(call)) continue;
      const fn = isObj(call.function) ? call.function : call;
      lines.push(callLine(role, fn.name, fn.arguments ?? fn.args, call.id));
    }
  return lines.length > 0 ? lines : [`${role}: (empty)`];
}

/**
 * Returns the payload as readable lines. `chat` is true when it was a message list,
 * which lets the renderer treat it as structured rather than free text.
 */
export function unpackPayload(raw: string): { text: string; chat: boolean } {
  const parsed = parseJson(raw);
  const messages = parsed === undefined ? null : extractMessages(parsed);
  if (!messages) return { text: raw, chat: false };
  return { text: messages.flatMap(messageLines).join("\n"), chat: true };
}
