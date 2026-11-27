"use client";

import { useState } from "react";
import { Input, Label, Select } from "./ui";

export interface DatasetOption {
  id: string;
  name: string;
}

const NEW = "__new__";

/**
 * Choose an existing dataset or name a new one. Submits `datasetId` or `newName`; the server
 * creates the dataset when it gets a name.
 */
export function DatasetPicker({
  datasets,
  idPrefix,
}: {
  datasets: DatasetOption[];
  idPrefix: string;
}) {
  const [choice, setChoice] = useState(datasets[0]?.id ?? NEW);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <Label htmlFor={`${idPrefix}-dataset`}>Dataset</Label>
        <Select
          id={`${idPrefix}-dataset`}
          className="w-full"
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
        >
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
          <option value={NEW}>New dataset…</option>
        </Select>
        {choice !== NEW && <input type="hidden" name="datasetId" value={choice} />}
      </div>
      {choice === NEW && (
        <div>
          <Label htmlFor={`${idPrefix}-new`}>New dataset name</Label>
          <Input id={`${idPrefix}-new`} name="newName" required maxLength={120} />
        </div>
      )}
    </div>
  );
}
