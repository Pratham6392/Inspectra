import {
  PayloadTooLargeError,
  type ProjectScope,
  UnauthorizedError,
  ValidationError,
} from "@inspectra/core";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

export type ResolveKey = (key: string) => Promise<ProjectScope | null>;

export function readApiKey(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return headers.get("x-api-key");
}

/** The caller's project, taken only from the API key (never from the path or body). */
export async function requireScope(c: Context, resolveKey: ResolveKey): Promise<ProjectScope> {
  const key = readApiKey(c.req.raw.headers);
  if (!key) throw new UnauthorizedError("Missing API key");
  const scope = await resolveKey(key);
  if (!scope) throw new UnauthorizedError("Invalid API key");
  return scope;
}

/** Rejects JSON bodies over `maxBytes` before they are read. */
export const jsonBodyLimit = (maxBytes: number) =>
  bodyLimit({
    maxSize: maxBytes,
    onError: () => {
      throw new PayloadTooLargeError();
    },
  });

/** Parses the JSON body; malformed JSON is a 400, not a 500. */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ValidationError("Body must be valid JSON");
  }
}
