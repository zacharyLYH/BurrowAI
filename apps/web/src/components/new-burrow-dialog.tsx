import { useEffect, useState } from "react";
import { AttachmentPicker } from "@/components/attach-dialog";
import { PredictionField } from "@/components/prediction";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/api";
import { useAttachments } from "@/lib/use-attachments";
import { isTouch } from "@/lib/utils";
import { usePredictionInput } from "@/lib/use-prediction";

type NewBurrowDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (question: string, prediction?: string, files?: File[]) => Promise<string | null>;
};

export function NewBurrowDialog({ open, onOpenChange, onCreate }: NewBurrowDialogProps) {
  const [questionText, setQuestionText] = useState("");
  const predictionInput = usePredictionInput();
  const attachmentState = useAttachments();
  const [submitError, setSubmitError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (open) setSubmitError("");
  }, [open]);

  const createBurrow = async () => {
    if (isSubmitting) return;
    const trimmedQuestion = questionText.trim();
    if (!trimmedQuestion) {
      setSubmitError("Ask a question or paste a link.");
      return;
    }
    setIsSubmitting(true);
    setSubmitError("");
    try {
      const createFailure = await onCreate(
        trimmedQuestion,
        predictionInput.submitText,
        attachmentState.submitFiles,
      );
      if (createFailure) {
        setSubmitError(createFailure);
        return;
      }
      setQuestionText("");
      attachmentState.clear();
      predictionInput.reset();
      onOpenChange(false);
    } catch (createCause) {
      setSubmitError(errorText(createCause));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !isSubmitting && onOpenChange(nextOpen)}>
      <DialogContent
        data-testid="new-burrow-dialog"
        aria-describedby={undefined}
        aria-label="New burrow"
        // The picker renders in its own portal, which counts as outside this
        // dialog; keep this composer open while the picker is on top.
        onInteractOutside={(outsideEvent) => {
          if (attachmentState.isPickerOpen) outsideEvent.preventDefault();
        }}
        onFocusOutside={(focusEvent) => {
          if (attachmentState.isPickerOpen) focusEvent.preventDefault();
        }}
        onEscapeKeyDown={(escapeEvent) => {
          if (attachmentState.isPickerOpen) escapeEvent.preventDefault();
        }}
      >
        <DialogTitle className="border-b px-4 py-3 text-sm font-semibold">New burrow</DialogTitle>
        <div className="space-y-3 p-4">
          <Textarea
            autoFocus
            data-testid="new-burrow-input"
            value={questionText}
            rows={3}
            placeholder="Ask a question or paste a link to start this burrow…"
            className="resize-none"
            onChange={(changeEvent) => setQuestionText(changeEvent.target.value)}
            onKeyDown={(keyEvent) => {
              // A phone keyboard only types; Start is the send button there.
              if (keyEvent.key === "Enter" && !keyEvent.shiftKey && !isTouch()) {
                keyEvent.preventDefault();
                void createBurrow();
              }
            }}
          />
          <AttachmentPicker scope="new-burrow" {...attachmentState.picker} />
          <PredictionField prediction={predictionInput} testId="new-burrow-prediction" />
          <p className="text-xs text-muted-foreground">Questions and links both work.</p>
          {submitError && (
            <p data-testid="new-burrow-error" role="alert" className="text-xs text-destructive">
              {submitError}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              data-testid="new-burrow-submit"
              size="sm"
              disabled={isSubmitting}
              onClick={() => void createBurrow()}
            >
              {isSubmitting ? "Starting…" : "Start"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
