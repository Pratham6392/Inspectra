/**
 * Every tenant-owned read or write takes a ProjectScope.
 * Only the auth layer creates one (from a verified API key or session),
 * so a query can't be written without a tenant filter.
 */
export interface ProjectScope {
  readonly workspaceId: string;
  readonly projectId: string;
}

export function projectScope(workspaceId: string, projectId: string): ProjectScope {
  return Object.freeze({ workspaceId, projectId });
}
