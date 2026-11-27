"use client";

import { useActionState } from "react";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import { type DatasetOption, DatasetPicker } from "./dataset-picker";
import { Button } from "./ui";

/** Adds every failing trace of a pattern to a dataset (one new version), skipping duplicates. */
export function PatternToDataset({
  datasets,
  action,
}: {
  datasets: DatasetOption[];
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE);
  return (
    <form action={formAction} className="space-y-3">
      <DatasetPicker datasets={datasets} idPrefix="pattern" />
      <Button disabled={pending}>{pending ? "Saving…" : "Save failing traces to dataset"}</Button>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.message && <p className="text-sm text-ok">{state.message}</p>}
    </form>
  );
}
