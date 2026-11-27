"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "traces", label: "Traces" },
  { href: "judges", label: "Judges" },
  { href: "patterns", label: "Patterns" },
  { href: "datasets", label: "Datasets" },
  { href: "evals", label: "Evals" },
  { href: "settings", label: "Settings" },
];

export function ProjectNav({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 overflow-x-auto md:flex-col">
      {ITEMS.map((item) => {
        const href = `/projects/${projectId}/${item.href}`;
        const active = pathname.startsWith(href);
        return (
          <Link
            key={item.href}
            href={href}
            className={`rounded-md px-3 py-1.5 text-sm whitespace-nowrap transition ${
              active
                ? "bg-accent-soft font-medium text-accent"
                : "text-muted hover:bg-glass-strong hover:text-fg"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
