import { useEffect, useState } from "react";
import { AttachmentPicker } from "@/components/attach-dialog";
import { PredictionField } from "@/components/prediction";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useAttachments } from "@/lib/use-attachments";
import { isTouch } from "@/lib/utils";
import { usePredictionInput } from "@/lib/use-prediction";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (question: string, prediction?: string, files?: File[]) => Promise<string | null>;
};

export function NewBurrowDialog({ open, onOpenChange, onCreate }: Props) {
  const [text, setText] = useState("");
  const prediction = usePredictionInput();
  const attachments = useAttachments();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  // A repeat Enter must not start a second burrow, and an old error must not
  // greet the next attempt.
  useEffect(() => {
    if (open) setError("");
  }, [open]);

  const submit = async () => {
    if (pending) return;
    const question = text.trim();
    if (!question) {
      setError("Ask a question or paste a link.");
      return;
    }
    setPending(true);
    setError("");
    const failure = await onCreate(
      question,
      prediction.submitValue,
      attachments.submitFiles,
    );
    setPending(false);
    if (failure) {
      setError(failure);
      return;
    }
    setText("");
    attachments.clear();
    prediction.reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent
        data-testid="new-burrow-dialog"
        aria-describedby={undefined}
        aria-label="New burrow"
        // The picker renders in its own portal, which counts as outside this
        // dialog; keep this composer open while the picker is on top.
        onInteractOutside={(event) => {
          if (attachments.dialogOpen) event.preventDefault();
        }}
        onFocusOutside={(event) => {
          if (attachments.dialogOpen) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (attachments.dialogOpen) event.preventDefault();
        }}
      >
        <DialogTitle className="border-b px-4 py-3 text-sm font-semibold">New burrow</DialogTitle>
        <div className="space-y-3 p-4">
          <Textarea
            autoFocus
            data-testid="new-burrow-input"
            value={text}
            rows={3}
            placeholder="Ask a question or paste a link to start this burrow…"
            className="resize-none"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // A phone keyboard only types; Start is the send button there.
              if (event.key === "Enter" && !event.shiftKey && !isTouch()) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <AttachmentPicker scope="new-burrow" {...attachments.picker} />
          <PredictionField prediction={prediction} testId="new-burrow-prediction" />
          <p className="text-xs text-muted-foreground">Questions and links both work.</p>
          {error && (
            <p data-testid="new-burrow-error" role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button data-testid="new-burrow-submit" size="sm" disabled={pending} onClick={() => void submit()}>
              {pending ? "Starting…" : "Start"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
