import { useState } from "react";

export type PredictionInput = {
  predictionText: string;
  isEditorOpen: boolean;
  submitText: string | undefined;
  setPredictionText: (predictionText: string) => void;
  setEditorOpen: (isEditorOpen: boolean) => void;
  reset: () => void;
};

export function usePredictionInput(): PredictionInput {
  const [predictionText, setPredictionText] = useState("");
  const [isEditorOpen, setEditorOpen] = useState(false);

  return {
    predictionText,
    isEditorOpen,
    submitText: predictionText.trim() || undefined,
    setPredictionText,
    setEditorOpen,
    reset: () => {
      setPredictionText("");
      setEditorOpen(false);
    },
  };
}
