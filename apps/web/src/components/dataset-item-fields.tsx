"use client";

import { useActionState, useState } from "react";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import { Button, Label, Textarea } from "./ui";

const EXPECTED_PLACEHOLDER =
  '{"must_contain": ["refund"], "required_tool": "lookup_order"}\nor {"exact": "the reference answer"}';

/** True when the text is empty or parses as JSON. */
function isJsonOrEmpty(text: string): boolean {
  if (!text.trim()) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The input / expected output / notes fields of a dataset item. Expected output is checked as
 * JSON while typing; the server validates its shape.
 */
export function ItemFields({
  idPrefix,
  defaultInput = "",
  defaultExpected = "",
  defaultNotes = "",
}: {
  idPrefix: string;
  defaultInput?: string;
  defaultExpected?: string;
  defaultNotes?: string;
}) {
  const [expected, setExpected] = useState(defaultExpected);
  const expectedValid = isJsonOrEmpty(expected);
  return (
    <>
      <div>
        <Label htmlFor={`${idPrefix}-input`}>Input (JSON or text)</Label>
        <Textarea
          id={`${idPrefix}-input`}
          name="input"
          rows={5}
          required
          defaultValue={defaultInput}
          className="font-mono text-xs"
        />
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-expected`}>Expected output (JSON, optional)</Label>
        <Textarea
          id={`${idPrefix}-expected`}
          name="expectedOutput"
          rows={3}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
          placeholder={EXPECTED_PLACEHOLDER}
          aria-invalid={!expectedValid}
          className="font-mono text-xs"
        />
        {!expectedValid && <p className="mt-1 text-xs text-danger">Not valid JSON.</p>}
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-notes`}>Notes</Label>
        <Textarea
          id={`${idPrefix}-notes`}
          name="notes"
          rows={2}
          maxLength={4000}
          defaultValue={defaultNotes}
        />
      </div>
    </>
  );
}

/** Add or edit form for one dataset item. */
export function ItemForm({
  idPrefix,
  action,
  submitLabel,
  defaults,
}: {
  idPrefix: string;
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  submitLabel: string;
  defaults?: { input: string; expected: string; notes: string };
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE);
  return (
    <form action={formAction} className="space-y-3">
      <ItemFields
        idPrefix={idPrefix}
        defaultInput={defaults?.input}
        defaultExpected={defaults?.expected}
        defaultNotes={defaults?.notes}
      />
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.message && <p className="text-sm text-ok">{state.message}</p>}
      <Button disabled={pending}>{pending ? "Saving…" : submitLabel}</Button>
    </form>
  );
}
