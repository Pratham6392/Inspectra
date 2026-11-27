"use client";

import { useState } from "react";
import { Button, Input, Label, Select } from "./ui";

/**
 * Builds a code grader's `code_config` ({checks: [...]}). The shapes mirror the code-grader
 * schema in @inspectra/judges, which is server code; the server re-validates everything.
 */

type CheckType =
  | "valid_json"
  | "max_latency_ms"
  | "no_error_spans"
  | "required_tool"
  | "text_match"
  | "expected_match";

const CHECK_TYPES: { type: CheckType; label: string; help: string }[] = [
  { type: "valid_json", label: "Valid JSON", help: "The final output parses as JSON." },
  { type: "max_latency_ms", label: "Max latency", help: "The run finished within a time limit." },
  { type: "no_error_spans", label: "No error spans", help: "No step ended with an error." },
  { type: "required_tool", label: "Required tool", help: "The agent called a given tool." },
  { type: "text_match", label: "Text match", help: "The final output contains or matches text." },
  {
    type: "expected_match",
    label: "Matches expected",
    help: "The output meets the dataset item's expected output (evals only).",
  },
];

/** Form-friendly draft of one check; converted to the stored shape by `toCheck`. */
interface Draft {
  key: number;
  type: CheckType;
  requiredKeys: string;
  thresholdMs: string;
  toolName: string;
  args: string;
  mode: "contains" | "not_contains" | "regex";
  pattern: string;
  caseSensitive: boolean;
}

function newDraft(type: CheckType, key: number): Draft {
  return {
    key,
    type,
    requiredKeys: "",
    thresholdMs: "10000",
    toolName: "",
    args: "",
    mode: "contains",
    pattern: "",
    caseSensitive: false,
  };
}

/** Returns the stored check, or an error message for the author. */
function toCheck(d: Draft): { check?: Record<string, unknown>; error?: string } {
  switch (d.type) {
    case "valid_json": {
      const keys = d.requiredKeys
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      return { check: keys.length ? { type: d.type, required_keys: keys } : { type: d.type } };
    }
    case "max_latency_ms": {
      const ms = Number(d.thresholdMs);
      if (!Number.isInteger(ms) || ms <= 0) return { error: "Latency must be a positive integer." };
      return { check: { type: d.type, threshold_ms: ms } };
    }
    case "required_tool": {
      if (!d.toolName.trim()) return { error: "Required tool needs a tool name." };
      if (!d.args.trim()) return { check: { type: d.type, tool_name: d.toolName.trim() } };
      let parsed: unknown;
      try {
        parsed = JSON.parse(d.args);
      } catch {
        return { error: "Tool arguments must be a JSON object." };
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return { error: "Tool arguments must be a JSON object." };
      const args = Object.entries(parsed).map(([key, value]) => ({ key, value }));
      return { check: { type: d.type, tool_name: d.toolName.trim(), args } };
    }
    case "text_match":
      if (!d.pattern) return { error: "Text match needs a pattern." };
      return {
        check: { type: d.type, mode: d.mode, pattern: d.pattern, case_sensitive: d.caseSensitive },
      };
    default:
      return { check: { type: d.type } };
  }
}

/** Renders the builder plus a hidden `codeConfig` input holding the JSON the server parses. */
export function CodeCheckBuilder() {
  const [drafts, setDrafts] = useState<Draft[]>([newDraft("no_error_spans", 0)]);
  const [nextType, setNextType] = useState<CheckType>("valid_json");
  const [counter, setCounter] = useState(1);

  const results = drafts.map(toCheck);
  const firstError = results.find((r) => r.error)?.error;
  const config = JSON.stringify({ checks: results.flatMap((r) => (r.check ? [r.check] : [])) });

  const update = (key: number, patch: Partial<Draft>) =>
    setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  return (
    <div className="space-y-3">
      <input type="hidden" name="codeConfig" value={config} />
      {drafts.map((d) => {
        const meta = CHECK_TYPES.find((t) => t.type === d.type);
        return (
          <div key={d.key} className="space-y-2 rounded-md border border-line p-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">{meta?.label}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted">{meta?.help}</span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDrafts((list) => list.filter((x) => x.key !== d.key))}
              >
                Remove
              </Button>
            </div>
            <CheckFields draft={d} onChange={(patch) => update(d.key, patch)} />
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Check type"
          value={nextType}
          onChange={(e) => setNextType(e.target.value as CheckType)}
        >
          {CHECK_TYPES.map((t) => (
            <option key={t.type} value={t.type}>
              {t.label}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          variant="secondary"
          disabled={drafts.length >= 20}
          onClick={() => {
            setDrafts((list) => [...list, newDraft(nextType, counter)]);
            setCounter((c) => c + 1);
          }}
        >
          Add check
        </Button>
      </div>
      {drafts.length === 0 && <p className="text-sm text-warn">Add at least one check.</p>}
      {firstError && <p className="text-sm text-danger">{firstError}</p>}
    </div>
  );
}

function CheckFields({
  draft: d,
  onChange,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const id = (field: string) => `check-${d.key}-${field}`;
  switch (d.type) {
    case "valid_json":
      return (
        <div>
          <Label htmlFor={id("keys")}>Required keys (comma separated, optional)</Label>
          <Input
            id={id("keys")}
            value={d.requiredKeys}
            placeholder="answer, sources.0.url"
            onChange={(e) => onChange({ requiredKeys: e.target.value })}
          />
        </div>
      );
    case "max_latency_ms":
      return (
        <div>
          <Label htmlFor={id("ms")}>Threshold (ms)</Label>
          <Input
            id={id("ms")}
            type="number"
            min={1}
            value={d.thresholdMs}
            onChange={(e) => onChange({ thresholdMs: e.target.value })}
          />
        </div>
      );
    case "required_tool":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <Label htmlFor={id("tool")}>Tool name</Label>
            <Input
              id={id("tool")}
              value={d.toolName}
              onChange={(e) => onChange({ toolName: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor={id("args")}>Arguments (JSON object, optional)</Label>
            <Input
              id={id("args")}
              className="font-mono"
              value={d.args}
              placeholder='{"city": "Paris"}'
              onChange={(e) => onChange({ args: e.target.value })}
            />
          </div>
        </div>
      );
    case "text_match":
      return (
        <div className="grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-end">
          <div>
            <Label htmlFor={id("mode")}>Mode</Label>
            <Select
              id={id("mode")}
              value={d.mode}
              onChange={(e) => onChange({ mode: e.target.value as Draft["mode"] })}
            >
              <option value="contains">contains</option>
              <option value="not_contains">does not contain</option>
              <option value="regex">regex</option>
            </Select>
          </div>
          <div>
            <Label htmlFor={id("pattern")}>Pattern</Label>
            <Input
              id={id("pattern")}
              className="font-mono"
              maxLength={200}
              value={d.pattern}
              onChange={(e) => onChange({ pattern: e.target.value })}
            />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={d.caseSensitive}
              onChange={(e) => onChange({ caseSensitive: e.target.checked })}
            />
            Case sensitive
          </label>
        </div>
      );
    default:
      return null;
  }
}
