"use client";

import { useActionState, useState } from "react";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import { ItemFields } from "./dataset-item-fields";
import { type DatasetOption, DatasetPicker } from "./dataset-picker";
import { Button } from "./ui";

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

/** "Save to dataset" on a trace: the input is pre-filled from the root span and editable. */
export function SaveToDataset({
  datasets,
  defaultInput,
  action,
}: {
  datasets: DatasetOption[];
  defaultInput: string;
  action: Action;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE);

  if (!open)
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Save to dataset
      </Button>
    );

  return (
    <form action={formAction} className="space-y-3">
      <DatasetPicker datasets={datasets} idPrefix="save" />
      <ItemFields idPrefix="save" defaultInput={defaultInput} />
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.message && <p className="text-sm text-ok">{state.message}</p>}
      <div className="flex gap-2">
        <Button disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}
