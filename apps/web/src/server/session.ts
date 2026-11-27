import "server-only";
import { ensureWorkspace, requireProjectAccess } from "@inspectra/auth";
import { NotFoundError } from "@inspectra/core";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "./auth";
import { db } from "./db";

/** The signed-in user, or a redirect to /login. Cached per request. */
export const requireUser = cache(async () => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  return session.user;
});

export const requireWorkspace = cache(async () => {
  const user = await requireUser();
  const workspace = await ensureWorkspace(db, user.id, user.name || user.email);
  return { user, workspace };
});

/** Resolves a project the user may access into a ProjectScope, or renders 404. */
export const requireProject = cache(async (projectId: string) => {
  const user = await requireUser();
  try {
    const { scope, projectName } = await requireProjectAccess(db, user.id, projectId);
    return { user, scope, projectName };
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
});
