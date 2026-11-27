"use client";

import { useActionState } from "react";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import { Button, Input, Label, Textarea } from "./ui";

export function CreateDatasetForm({
  action,
}: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE);
  return (
    <form action={formAction} className="space-y-3">
      <div>
        <Label htmlFor="dataset-name">Name</Label>
        <Input id="dataset-name" name="name" required maxLength={120} />
      </div>
      <div>
        <Label htmlFor="dataset-description">Description</Label>
        <Textarea id="dataset-description" name="description" rows={2} maxLength={1000} />
      </div>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      <Button disabled={pending}>{pending ? "Creating…" : "Create dataset"}</Button>
    </form>
  );
}
