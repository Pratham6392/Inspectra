"use client";

import { useRef, useState } from "react";
import { Button, Input, Label, Textarea } from "./ui";

interface Template {
  id: string;
  name: string;
  prompt: string;
}

/** Create-a-judge form; picking a template pre-fills the name and prompt. */
export function JudgeForm({
  templates,
  action,
}: {
  templates: readonly Template[];
  action: (fd: FormData) => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");

  return (
    <form
      ref={formRef}
      action={async (fd) => {
        await action(fd);
        setName("");
        setPrompt("");
      }}
      className="space-y-4"
    >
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
              }}
              className="rounded-md border border-line bg-glass-strong px-2.5 py-1 text-xs shadow-control transition-colors hover:border-accent hover:text-accent"
            >
              {t.name}
            </button>
          ))}
        </div>
      </div>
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
      <div>
        <Label htmlFor="judge-prompt">Criteria</Label>
        <Textarea
          id="judge-prompt"
          name="prompt"
          rows={4}
          required
          minLength={10}
          maxLength={4000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe what a failed run looks like. The judge marks a run as failed when it matches."
        />
      </div>
      <Button>Create judge</Button>
    </form>
  );
}
