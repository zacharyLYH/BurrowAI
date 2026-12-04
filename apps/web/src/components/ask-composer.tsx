import type { KeyboardEvent } from "react";
import type { Preset } from "@burrowai/types";
import { Button } from "@/components/ui/button";
import { presetFromKey } from "@/lib/settings";
import { useAttachments } from "@/lib/use-attachments";
import { usePredictionInput } from "@/lib/use-prediction";
import { isTouch } from "@/lib/utils";

// What every ask surface hands to its caller: the typed question, the preset
// that was picked (if any), the optional prediction, and staged files.
export type AskDraftSubmission = {
  questionText: string;
  chosenPreset?: Preset;
  predictionText?: string;
  uploadFiles?: File[];
};

// The selection popover and the card drawer differ only in where they appear
// and who receives the ask, so the draft and its keyboard contract live here.
export function useAskDraft({
  questionText,
  presets,
  onSubmitAsk,
  onDismissComposer,
  onAttachmentDialogClose,
}: {
  questionText: string;
  presets: Preset[];
  onSubmitAsk: (submission: AskDraftSubmission) => void;
  onDismissComposer: () => void;
  onAttachmentDialogClose?: () => void;
}) {
  const predictionDraft = usePredictionInput();
  const attachmentDraft = useAttachments(onAttachmentDialogClose);

  const submitDraft = (chosenPreset?: Preset) => {
    if (!questionText.trim() && !chosenPreset) return;
    onSubmitAsk({
      questionText,
      ...(chosenPreset ? { chosenPreset } : {}),
      predictionText: predictionDraft.submitValue,
      uploadFiles: attachmentDraft.submitFiles,
    });
    predictionDraft.reset();
    attachmentDraft.clear();
  };

  const handleComposerKeyDown = (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.key === "Escape") {
      // An ask field owns Escape: it must not also close the surface behind it.
      event.stopPropagation();
      onDismissComposer();
      return;
    }
    // A phone keyboard only types: Return is a newline and digits are text.
    if (isTouch()) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitDraft();
      return;
    }
    // Digits pick a preset only when the box is empty, so numbers type.
    const keyboardPreset = presetFromKey(event.key, questionText, presets);
    if (keyboardPreset) {
      event.preventDefault();
      submitDraft(keyboardPreset);
    }
  };

  return { predictionDraft, attachmentDraft, submitDraft, handleComposerKeyDown };
}

// Presets are numbered so a keyboard can pick one; both surfaces render the
// same row with different density.
export function AskPresetButtons({
  testIdPrefix,
  presets,
  size,
  variant,
  className,
  onPickPreset,
}: {
  testIdPrefix: string;
  presets: Preset[];
  size: "sm" | "xs";
  variant: "outline" | "ghost";
  className?: string;
  onPickPreset: (preset: Preset) => void;
}) {
  return (
    <>
      {presets.map((preset, presetIndex) => (
        <Button
          key={`${preset.label}-${presetIndex}`}
          data-testid={`${testIdPrefix}-${presetIndex}`}
          size={size}
          variant={variant}
          className={className}
          onClick={() => onPickPreset(preset)}
        >
          {presetIndex + 1} {preset.label}
        </Button>
      ))}
    </>
  );
}
