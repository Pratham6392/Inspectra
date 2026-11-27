import { createHash, randomBytes } from "node:crypto";

/** Random URL-safe id with an optional readable prefix, e.g. `prj_9f2c...`. */
export function newId(prefix?: string): string {
  const id = randomBytes(12).toString("base64url");
  return prefix ? `${prefix}_${id}` : id;
}

/** Deterministic id from parts, so retried jobs produce the same row (idempotency). */
export function stableId(prefix: string, ...parts: string[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest("base64url");
  return `${prefix}_${digest.slice(0, 24)}`;
}

/** Deterministic number in [0, 100) used for sampling decisions. */
export function hashToPercent(...parts: string[]): number {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest();
  return digest.readUInt32BE(0) % 100;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
