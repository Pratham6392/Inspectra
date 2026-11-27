import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/**
 * Shared building blocks. Every page composes these, so the look stays consistent:
 * 6px radius everywhere, glass panels, theme colors only.
 */

export function Logo() {
  return (
    <span className="flex items-center gap-2 font-semibold tracking-tight text-fg">
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="9" cy="9" r="6.5" fill="none" className="stroke-accent" strokeWidth="2" />
        <path d="M14 14l4 4" className="stroke-accent" strokeWidth="2" strokeLinecap="round" />
        <path
          d="M6 9.5h1.5l1-2.5 1.5 4 1-1.5H12"
          fill="none"
          className="stroke-fg"
          strokeWidth="1.3"
        />
      </svg>
      Inspectra
    </span>
  );
}

const BUTTON_BASE =
  "inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

const BUTTON_VARIANTS = {
  primary: "bg-accent text-accent-fg shadow-control hover:opacity-90",
  secondary: "border border-line bg-glass-strong text-fg shadow-control hover:border-line-strong",
  danger: "border border-line bg-glass-strong text-danger shadow-control hover:bg-danger-soft",
  ghost: "text-muted hover:bg-glass-strong hover:text-fg",
} as const;

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: keyof typeof BUTTON_VARIANTS }) {
  return (
    <button
      type="submit"
      {...props}
      className={`${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} ${className}`}
    />
  );
}

const FIELD =
  "w-full rounded-md border border-line bg-glass-strong px-3 py-2 text-sm text-fg shadow-control placeholder:text-muted transition-colors hover:border-line-strong focus:border-accent focus:outline-none";

export function Input(props: ComponentProps<"input">) {
  return <input {...props} className={`${FIELD} ${props.className ?? ""}`} />;
}

export function Textarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className={`${FIELD} ${props.className ?? ""}`} />;
}

export function Select(props: ComponentProps<"select">) {
  return <select {...props} className={`${FIELD} w-auto ${props.className ?? ""}`} />;
}

export function Label({ children, htmlFor }: { children: ReactNode; htmlFor: string }) {
  return (
    <label
      htmlFor={htmlFor}
      className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase"
    >
      {children}
    </label>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`glass ${className}`}>{children}</div>;
}

export function PanelHeader({ children }: { children: ReactNode }) {
  return (
    <div className="border-b border-line px-4 py-2.5 text-xs font-medium tracking-wide text-muted uppercase">
      {children}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Panel className="px-6 py-12 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mx-auto mt-2 max-w-md text-sm text-muted">{children}</div>}
    </Panel>
  );
}

/** A small rectangular label (6px radius, never a pill). */
const TONES = {
  danger: "bg-danger-soft text-danger",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  accent: "bg-accent-soft text-accent",
  neutral: "bg-glass-strong text-muted border border-line",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: "ok" | "error" | "unset" }) {
  return status === "error" ? <Badge tone="danger">error</Badge> : <Badge tone="ok">ok</Badge>;
}

export function SeverityBadge({ severity }: { severity: "low" | "medium" | "high" }) {
  const tone: Tone = severity === "high" ? "danger" : severity === "medium" ? "warn" : "neutral";
  return <Badge tone={tone}>{severity}</Badge>;
}

/** Text and border color per span kind (static class names so Tailwind can see them). */
const KIND_TEXT: Record<string, string> = {
  agent: "text-kind-agent border-kind-agent",
  llm: "text-kind-llm border-kind-llm",
  tool: "text-kind-tool border-kind-tool",
  retriever: "text-kind-retriever border-kind-retriever",
};
const KIND_FILL: Record<string, string> = {
  agent: "bg-kind-agent",
  llm: "bg-kind-llm",
  tool: "bg-kind-tool",
  retriever: "bg-kind-retriever",
};

export function KindBadge({ kind }: { kind: string }) {
  return (
    <span
      className={`inline-block rounded-md border px-1.5 py-px font-mono text-[10px] font-semibold tracking-wide uppercase ${KIND_TEXT[kind] ?? "text-kind-other border-kind-other"}`}
    >
      {kind}
    </span>
  );
}

export function kindFillClass(kind: string): string {
  return KIND_FILL[kind] ?? "bg-kind-other";
}

export function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-xs tracking-wide text-muted uppercase">{label}</div>
      <div className="mt-0.5 font-medium">{children}</div>
    </div>
  );
}

export function CodeBlock({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <pre
      className={`overflow-auto rounded-md border border-line bg-glass-strong p-3 font-mono text-xs ${className}`}
    >
      {children}
    </pre>
  );
}

export function TextLink(props: ComponentProps<typeof Link>) {
  return <Link {...props} className={`text-accent hover:underline ${props.className ?? ""}`} />;
}
