import { NotFoundError, newId, type ProjectScope, projectScope } from "@inspectra/core";
import { type Database, projects, workspaceMembers, workspaces } from "@inspectra/db";
import { and, asc, eq } from "drizzle-orm";

/**
 * Returns the user's workspace, creating a personal one on first use.
 * (One workspace per user for the MVP; the schema already supports many.)
 */
export async function ensureWorkspace(db: Database, userId: string, userName: string) {
  const [membership] = await db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaces.createdAt))
    .limit(1);
  if (membership) return membership;

  const id = newId("ws");
  const name = `${userName}'s workspace`;
  await db.transaction(async (tx) => {
    await tx.insert(workspaces).values({ id, name });
    await tx.insert(workspaceMembers).values({ workspaceId: id, userId, role: "owner" });
  });
  return { id, name };
}

export async function listProjects(db: Database, workspaceId: string) {
  return db
    .select()
    .from(projects)
    .where(eq(projects.workspaceId, workspaceId))
    .orderBy(asc(projects.createdAt));
}

export async function createProject(db: Database, workspaceId: string, name: string) {
  const id = newId("prj");
  await db.insert(projects).values({ id, workspaceId, name });
  return { id, name };
}

/**
 * The only way the web app obtains a ProjectScope: verifies the user is a
 * member of the workspace that owns the project.
 */
export async function requireProjectAccess(
  db: Database,
  userId: string,
  projectId: string,
): Promise<{ scope: ProjectScope; projectName: string }> {
  const [row] = await db
    .select({ projectId: projects.id, workspaceId: projects.workspaceId, name: projects.name })
    .from(projects)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, projects.workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .where(eq(projects.id, projectId))
    .limit(1);
  // Same error for "doesn't exist" and "not yours", so ids can't be probed.
  if (!row) throw new NotFoundError("Project not found");
  return { scope: projectScope(row.workspaceId, row.projectId), projectName: row.name };
}
