import type { KeyboardEvent } from "react";
import type { Preset } from "@burrowai/types";
import { Button } from "@/components/ui/button";
import { presetFromKey } from "@/lib/settings";
import { useAttachments } from "@/lib/use-attachments";
import { usePredictionInput } from "@/lib/use-prediction";
import { isTouch } from "@/lib/utils";

export type AskDraftSubmission = {
  questionText: string;
  chosenPreset?: Preset;
  predictionText?: string;
  uploadFiles?: File[];
};

// Grow to fit the text up to the cap, then scroll. A fixed rows=1 base keeps the
// card body from moving while the composer animates.
export function growComposerField(field: HTMLTextAreaElement | null, maxHeight: number) {
  if (!field) return;
  field.style.height = "auto";
  field.style.height = `${Math.min(maxHeight, field.scrollHeight)}px`;
  field.style.overflowY = field.scrollHeight > maxHeight ? "auto" : "hidden";
}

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
      predictionText: predictionDraft.submitText,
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
    // Return is a newline on every keyboard, desktop included. Sending is an
    // explicit button press only, so a long question can span several lines.
    if (event.key === "Enter") return;
    // Digits pick a preset only when the box is empty, so numbers type.
    if (isTouch()) return;
    const keyboardPreset = presetFromKey(event.key, questionText, presets);
    if (keyboardPreset) {
      event.preventDefault();
      submitDraft(keyboardPreset);
    }
  };

  return { predictionDraft, attachmentDraft, submitDraft, handleComposerKeyDown };
}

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
