import Link from "next/link";
import { ProjectNav } from "@/components/project-nav";
import { Logo } from "@/components/ui";
import { requireProject } from "@/server/session";

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { projectName } = await requireProject(projectId);

  return (
    <div className="flex min-h-screen flex-col gap-4 p-3 md:flex-row md:p-4">
      {/* The sidebar is a floating glass panel, matching the content panels. */}
      <aside className="glass px-3 py-4 md:sticky md:top-4 md:h-[calc(100vh-2rem)] md:w-56 md:shrink-0">
        <Link href="/projects" className="mb-5 block px-2">
          <Logo />
        </Link>
        <div className="mb-2 truncate px-2 text-xs font-medium tracking-wide text-muted uppercase">
          {projectName}
        </div>
        <ProjectNav projectId={projectId} />
      </aside>
      <main className="min-w-0 flex-1 px-[max(4px,env(safe-area-inset-left))] py-3 md:px-4">
        {children}
      </main>
    </div>
  );
}
