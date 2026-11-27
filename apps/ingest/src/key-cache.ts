import type { ProjectScope } from "@inspectra/core";

/**
 * Small in-memory TTL cache for API key lookups, so ingest doesn't hit
 * Postgres on every request. Revoked keys stop working within `ttlMs`.
 */
export class KeyCache {
  private readonly entries = new Map<string, { scope: ProjectScope | null; expiresAt: number }>();

  constructor(
    private readonly ttlMs = 60_000,
    private readonly maxEntries = 10_000,
  ) {}

  async resolve(key: string, load: (key: string) => Promise<ProjectScope | null>) {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > now) return hit.scope;

    const scope = await load(key);
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    // Cache misses briefly too, so a bad key can't hammer the database.
    this.entries.set(key, { scope, expiresAt: now + (scope ? this.ttlMs : 10_000) });
    return scope;
  }
}
