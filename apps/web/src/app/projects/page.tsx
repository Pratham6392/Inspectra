import { listProjects } from "@inspectra/auth";
import Link from "next/link";
import { Button, Input, Label, Logo, Panel } from "@/components/ui";
import { createProjectAction, signOutAction } from "@/server/actions";
import { db } from "@/server/db";
import { requireWorkspace } from "@/server/session";

export default async function ProjectsPage() {
  const { user, workspace } = await requireWorkspace();
  const projects = await listProjects(db, workspace.id);

  return (
    <div className="px-[max(16px,env(safe-area-inset-left))] py-8">
      <div className="mx-auto max-w-3xl">
        <header className="mb-10 flex items-center justify-between">
          <Logo />
          <form action={signOutAction} className="flex items-center gap-3 text-sm text-muted">
            <span className="hidden sm:inline">{user.email}</span>
            <Button variant="secondary">Sign out</Button>
          </form>
        </header>

        <h1 className="text-xl font-semibold">{workspace.name}</h1>
        <p className="mt-1 text-sm text-muted">
          Each project has its own traces, judges and API keys.
        </p>

        <div className="mt-6 grid gap-3">
          {projects.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}/traces`}>
              <Panel className="flex items-center justify-between px-4 py-3 transition hover:border-accent">
                <span className="font-medium">{p.name}</span>
                <span className="font-mono text-xs text-muted">{p.id}</span>
              </Panel>
            </Link>
          ))}
          {projects.length === 0 && (
            <p className="text-sm text-muted">No projects yet. Create one to get an API key.</p>
          )}
        </div>

        <Panel className="mt-8 p-4">
          <form action={createProjectAction} className="flex flex-wrap items-end gap-3">
            <div className="min-w-48 flex-1">
              <Label htmlFor="name">New project</Label>
              <Input
                id="name"
                name="name"
                placeholder="e.g. support-agent"
                required
                maxLength={80}
              />
            </div>
            <Button>Create project</Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}
