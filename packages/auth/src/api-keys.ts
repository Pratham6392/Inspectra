import { randomBytes } from "node:crypto";
import { newId, type ProjectScope, projectScope, sha256Hex } from "@inspectra/core";
import { apiKeys, type Database, projects } from "@inspectra/db";
import { and, desc, eq, isNull } from "drizzle-orm";

const KEY_PREFIX = "insp_";

export interface CreatedApiKey {
  id: string;
  /** Full secret. Shown to the user once and never stored. */
  secret: string;
  keyPrefix: string;
}

export function hashApiKey(secret: string): string {
  return sha256Hex(secret);
}

export async function createApiKey(
  db: Database,
  scope: ProjectScope,
  name: string,
): Promise<CreatedApiKey> {
  const secret = `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
  const id = newId("key");
  const keyPrefix = secret.slice(0, KEY_PREFIX.length + 6);
  await db.insert(apiKeys).values({
    id,
    projectId: scope.projectId,
    name,
    keyHash: hashApiKey(secret),
    keyPrefix,
  });
  return { id, secret, keyPrefix };
}

export async function listApiKeys(db: Database, scope: ProjectScope) {
  return db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      keyPrefix: apiKeys.keyPrefix,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.projectId, scope.projectId))
    .orderBy(desc(apiKeys.createdAt));
}

export async function revokeApiKey(db: Database, scope: ProjectScope, keyId: string) {
  await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, scope.projectId)));
}

/** Resolves an SDK key to the project it belongs to, or null if unknown or revoked. */
export async function verifyApiKey(db: Database, secret: string): Promise<ProjectScope | null> {
  if (!secret.startsWith(KEY_PREFIX)) return null;
  const [row] = await db
    .select({ keyId: apiKeys.id, projectId: projects.id, workspaceId: projects.workspaceId })
    .from(apiKeys)
    .innerJoin(projects, eq(projects.id, apiKeys.projectId))
    .where(and(eq(apiKeys.keyHash, hashApiKey(secret)), isNull(apiKeys.revokedAt)))
    .limit(1);
  if (!row) return null;

  // Best effort; never block ingest on this write.
  db.update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, row.keyId))
    .catch(() => {});

  return projectScope(row.workspaceId, row.projectId);
}
