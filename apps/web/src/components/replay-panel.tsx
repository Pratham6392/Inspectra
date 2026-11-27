"use client";

import { useState, useTransition } from "react";
import type { ReplayActionResult } from "@/server/eval-actions";
import { Badge, Button, CodeBlock, Label, Select, Textarea } from "./ui";

interface Recorded {
  system?: string;
  messages: { role: "user" | "assistant"; content: string }[];
}

/**
 * Re-runs an LLM span on one of Inspectra's own models with editable messages, and shows the
 * recorded output next to the replayed one.
 */
export function ReplayPanel({
  recorded,
  originalOutput,
  recordedModel,
  models,
  disabledReason,
  replay,
}: {
  recorded: Recorded;
  originalOutput: string | null;
  recordedModel: string | null;
  models: readonly string[];
  /** Set when AI is not configured; the panel explains instead of offering a replay. */
  disabledReason: string | null;
  replay: (request: unknown) => Promise<ReplayActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => JSON.stringify(recorded, null, 2));
  const [model, setModel] = useState(models[0] ?? "");
  const [result, setResult] = useState<ReplayActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [parseError, setParseError] = useState<string | null>(null);

  if (!open)
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Replay
      </Button>
    );

  if (disabledReason)
    return (
      <div className="rounded-md border border-line bg-glass-strong px-3 py-2 text-sm text-muted">
        Replay is unavailable: {disabledReason}.
      </div>
    );

  const differs = !recordedModel || !sameModel(recordedModel, model);

  const run = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setParseError('Messages must be valid JSON: {"system"?: string, "messages": [...]}.');
      return;
    }
    setParseError(null);
    const request = { ...(parsed as object), model };
    startTransition(async () => setResult(await replay(request)));
  };

  return (
    <div className="space-y-3 rounded-md border border-line p-3">
      <div>
        <Label htmlFor="replay-messages">Messages (edit before replaying)</Label>
        <Textarea
          id="replay-messages"
          rows={10}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="font-mono text-xs"
        />
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="replay-model">Model</Label>
          <Select id="replay-model" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        </div>
        <Button type="button" disabled={pending} onClick={run}>
          {pending ? "Replaying…" : "Run replay"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      {differs && (
        <p className="text-xs text-warn">
          {recordedModel
            ? `The span was recorded on ${recordedModel}; this replay runs on ${model}, so differences may come from the model change.`
            : "The span recorded no model; the replay may run on a different model than the original."}
        </p>
      )}
      {parseError && <p className="text-sm text-danger">{parseError}</p>}
      {result && !result.ok && <p className="text-sm text-danger">{result.error}</p>}
      {result?.ok && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2 text-xs font-medium tracking-wide text-muted uppercase">
              Original
              {recordedModel && <span className="font-mono normal-case">{recordedModel}</span>}
            </div>
            <CodeBlock className="max-h-96 whitespace-pre-wrap break-words">
              {originalOutput ?? "(no recorded output)"}
            </CodeBlock>
          </div>
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2 text-xs font-medium tracking-wide text-muted uppercase">
              Replayed
              <span className="font-mono normal-case">{result.result.model}</span>
              {result.result.modelDiffers && <Badge tone="warn">different model</Badge>}
            </div>
            <CodeBlock className="max-h-96 whitespace-pre-wrap break-words">
              {result.result.replayed}
            </CodeBlock>
          </div>
        </div>
      )}
    </div>
  );
}

/** Client copy of sameModel from @inspectra/evals (that package is server code). */
function sameModel(a: string, b: string): boolean {
  const norm = (m: string) => m.trim().toLowerCase().split("/").at(-1) ?? "";
  return norm(a) === norm(b);
}
