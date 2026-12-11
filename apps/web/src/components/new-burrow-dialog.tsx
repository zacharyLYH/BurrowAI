import { useEffect, useRef, useState } from "react";
import { AttachmentPicker } from "@/components/attach-dialog";
import { PredictionField } from "@/components/prediction";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/api";
import { fetchSurpriseMe, SurpriseMeError } from "@/lib/surprise-me";
import { useAttachments } from "@/lib/use-attachments";
import { isTouch } from "@/lib/utils";
import { usePredictionInput } from "@/lib/use-prediction";

type SurprisePhase = "idle" | "finding" | "slow" | "starting";

type NewBurrowDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (question: string, prediction?: string, files?: File[]) => Promise<string | null>;
  onSurprise: (question: string) => Promise<string | null>;
};

function Sparkle() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden
      className="size-4"
    >
      <path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" />
      <path d="M19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z" />
    </svg>
  );
}

function Spinner() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-4 animate-spin">
      <circle
        cx="12"
        cy="12"
        r="9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeOpacity="0.25"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NewBurrowDialog({
  open,
  onOpenChange,
  onCreate,
  onSurprise,
}: NewBurrowDialogProps) {
  const [tab, setTab] = useState("ask");
  const [questionText, setQuestionText] = useState("");
  const predictionInput = usePredictionInput();
  const attachmentState = useAttachments();
  const [submitError, setSubmitError] = useState("");
  const [surpriseError, setSurpriseError] = useState("");
  const [surprisePhase, setSurprisePhase] = useState<SurprisePhase>("idle");
  const [retryAt, setRetryAt] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const surpriseController = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setSubmitError("");
      setSurpriseError("");
      setSurprisePhase("idle");
      setTab("ask");
    }
  }, [open]);

  useEffect(() => () => surpriseController.current?.abort(), []);

  useEffect(() => {
    if (surprisePhase !== "finding") return;
    const slowTimer = setTimeout(() => setSurprisePhase("slow"), 4000);
    return () => clearTimeout(slowTimer);
  }, [surprisePhase]);

  useEffect(() => {
    if (retryAt <= Date.now()) return;
    const retryTimer = setTimeout(() => setRetryAt(0), retryAt - Date.now());
    return () => clearTimeout(retryTimer);
  }, [retryAt]);

  const isSurprising = surprisePhase !== "idle";
  const isBusy = isSubmitting || isSurprising;
  const surpriseLabel =
    surprisePhase === "finding"
      ? "Finding a topic…"
      : surprisePhase === "slow"
        ? "Still looking…"
        : surprisePhase === "starting"
          ? "Starting burrow…"
          : "Surprise me";

  const createBurrow = async () => {
    if (isBusy) return;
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

  const surpriseMe = async () => {
    if (isBusy || surpriseController.current || Date.now() < retryAt) return;
    const controller = new AbortController();
    surpriseController.current = controller;
    setSurpriseError("");
    setSurprisePhase("finding");
    try {
      const question = await fetchSurpriseMe(controller.signal);
      if (controller.signal.aborted) return;
      setSurprisePhase("starting");
      const createFailure = await onSurprise(question);
      if (createFailure) {
        setSurpriseError(createFailure);
        setSurprisePhase("idle");
        return;
      }
      onOpenChange(false);
    } catch (surpriseCause) {
      if (controller.signal.aborted) return;
      if (surpriseCause instanceof SurpriseMeError) {
        setSurpriseError(surpriseCause.message);
        if (surpriseCause.kind === "busy") setRetryAt(Date.now() + surpriseCause.retryAfterMs);
      } else {
        setSurpriseError("Couldn't find a topic. Try again.");
      }
      setSurprisePhase("idle");
    } finally {
      surpriseController.current = null;
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (surprisePhase === "finding" || surprisePhase === "slow") {
        surpriseController.current?.abort();
        setSurprisePhase("idle");
      }
      // A create already in flight owns the next screen; closing would lie.
      if (isSubmitting || surprisePhase === "starting") return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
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
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mx-4 mt-3 grid w-auto grid-cols-2">
            <TabsTrigger
              value="ask"
              data-testid="new-burrow-tab-ask"
              disabled={isBusy}
              className="h-auto min-h-8 whitespace-normal px-2 py-1 text-xs leading-tight"
            >
              I have a curious question
            </TabsTrigger>
            <TabsTrigger
              value="random"
              data-testid="new-burrow-tab-random"
              disabled={isBusy}
              className="h-auto min-h-8 whitespace-normal px-2 py-1 text-xs leading-tight"
            >
              Teach me something random
            </TabsTrigger>
          </TabsList>

          <TabsContent value="ask" forceMount>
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
                <p
                  data-testid="new-burrow-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {submitError}
                </p>
              )}
              <div className="flex justify-end">
                <Button
                  data-testid="new-burrow-submit"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => void createBurrow()}
                >
                  {isSubmitting ? "Starting…" : "Start"}
                </Button>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="random" forceMount>
            <div className="space-y-3 p-4">
              <p className="text-xs text-muted-foreground">
                A notable Wikipedia topic, formatted into a question.
              </p>
              <Button
                data-testid="surprise-me"
                data-phase={surprisePhase}
                aria-busy={isSurprising || undefined}
                disabled={isBusy || Date.now() < retryAt}
                className="db-surprise relative w-full overflow-hidden"
                onClick={() => void surpriseMe()}
              >
                {!isSurprising && <span aria-hidden className="db-surprise-sweep" />}
                <span className="relative z-10 inline-flex items-center gap-2">
                  {isSurprising ? <Spinner /> : <Sparkle />}
                  {surpriseLabel}
                </span>
              </Button>
              <p className="sr-only" role="status" aria-live="polite">
                {isSurprising ? surpriseLabel : ""}
              </p>
              {surpriseError && (
                <p
                  data-testid="surprise-me-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {surpriseError}
                </p>
              )}
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
