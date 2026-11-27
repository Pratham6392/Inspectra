"use client";

import { useActionState, useState } from "react";
import { Button, Input, Label } from "./ui";

type Action = (prev: { secret: string | null }, fd: FormData) => Promise<{ secret: string | null }>;

/** Creates a key and shows the secret exactly once. */
export function ApiKeyForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, { secret: null });
  const [copied, setCopied] = useState(false);

  return (
    <div className="space-y-3">
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <Label htmlFor="key-name">Key name</Label>
          <Input id="key-name" name="name" placeholder="e.g. production" maxLength={80} />
        </div>
        <Button disabled={pending}>{pending ? "Creating…" : "Create API key"}</Button>
      </form>
      {state.secret && (
        <div className="rounded-md border border-accent bg-accent-soft p-3 text-sm">
          <p className="mb-2 font-medium">Copy this key now. It won't be shown again.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-glass-strong px-2 py-1 font-mono text-xs select-all">
              {state.secret}
            </code>
            <Button
              type="button"
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(state.secret ?? "");
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
