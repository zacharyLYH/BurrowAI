import { useState } from "react";

export type PredictionInput = {
  value: string;
  open: boolean;
  submitValue: string | undefined;
  setValue: (value: string) => void;
  setOpen: (open: boolean) => void;
  reset: () => void;
};

// One draft owner for every ask surface: open state, trimmed submit value and
// reset after a successful ask.
export function usePredictionInput(): PredictionInput {
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);

  return {
    value,
    open,
    submitValue: value.trim() || undefined,
    setValue,
    setOpen,
    reset: () => {
      setValue("");
      setOpen(false);
    },
  };
}
