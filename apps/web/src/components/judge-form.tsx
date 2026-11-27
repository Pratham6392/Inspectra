"use client";

import { useActionState, useState } from "react";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import { CodeCheckBuilder } from "./code-check-builder";
import { Button, Input, Label, Textarea } from "./ui";

/** Mirrors MAX_JUDGE_PROMPT_CHARS; imported values from @inspectra/judges would pull server code into the client bundle. */
const MAX_PROMPT_CHARS = 12_000;

interface Template {
  id: string;
  name: string;
  prompt: string;
}

type Kind = "llm" | "code";

/**
 * Create-a-judge form. An LLM judge reads the trace against written criteria (a template
 * pre-fills them); a code grader runs deterministic checks and never calls a model.
 */
export function JudgeForm({
  templates,
  action,
}: {
  templates: readonly Template[];
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
}) {
  const [kind, setKind] = useState<Kind>("llm");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [templateId, setTemplateId] = useState("");
  // Bumped after a successful create so the builder starts fresh.
  const [formKey, setFormKey] = useState(0);
  const [state, formAction, pending] = useActionState(async (prev: FormState, fd: FormData) => {
    const next = await action(prev, fd);
    if (!next.error) {
      setName("");
      setPrompt("");
      setTemplateId("");
      setFormKey((k) => k + 1);
    }
    return next;
  }, EMPTY_FORM_STATE);

  return (
    <form key={formKey} action={formAction} className="space-y-4">
      <input type="hidden" name="kind" value={kind} />
      <div className="inline-flex rounded-md border border-line p-0.5" role="tablist">
        {(["llm", "code"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            onClick={() => setKind(k)}
            className={`rounded-md px-3 py-1 text-sm transition-colors ${
              kind === k ? "bg-accent-soft font-medium text-accent" : "text-muted hover:text-fg"
            }`}
          >
            {k === "llm" ? "LLM judge" : "Code grader"}
          </button>
        ))}
      </div>

      {kind === "llm" && (
        <>
          {/* The server looks the template's categories up by id; editing the prompt keeps them. */}
          <input type="hidden" name="template" value={templateId} />
          <div>
            <span className="mb-1 block text-xs font-medium tracking-wide text-muted uppercase">
              Start from a template
            </span>
            <div className="flex flex-wrap gap-2">
              {templates.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setName(t.name);
                    setPrompt(t.prompt);
                    setTemplateId(t.id);
                  }}
                  className="rounded-md border border-line bg-glass-strong px-2.5 py-1 text-xs shadow-control transition-colors hover:border-accent hover:text-accent"
                >
                  {t.name}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <div>
          <Label htmlFor="judge-name">Name</Label>
          <Input
            id="judge-name"
            name="name"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="judge-sample">Sample %</Label>
          <Input
            id="judge-sample"
            name="sampleRate"
            type="number"
            min={0}
            max={100}
            defaultValue={100}
            required
          />
        </div>
      </div>

      {kind === "llm" ? (
        <div>
          <Label htmlFor="judge-prompt">Criteria</Label>
          <Textarea
            id="judge-prompt"
            name="prompt"
            rows={8}
            required
            minLength={10}
            maxLength={MAX_PROMPT_CHARS}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe what a failed run looks like. The judge marks a run as failed when it matches."
          />
        </div>
      ) : (
        <>
          <div>
            <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">
              Checks (all must pass)
            </span>
            <CodeCheckBuilder />
          </div>
          <div>
            <Label htmlFor="judge-description">Description (optional)</Label>
            <Input
              id="judge-description"
              name="prompt"
              maxLength={MAX_PROMPT_CHARS}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Defaults to the list of checks"
            />
          </div>
        </>
      )}

      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      <Button disabled={pending}>
        {pending ? "Creating…" : kind === "llm" ? "Create judge" : "Create code grader"}
      </Button>
    </form>
  );
}
