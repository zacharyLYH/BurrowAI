import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useReactFlow } from "@xyflow/react";
import { motion } from "motion/react";
import type { Node as BurrowNode, Preset } from "@burrowai/types";
import { AskPresetButtons, useAskDraft } from "@/components/ask-composer";
import { AttachmentPicker } from "@/components/attach-dialog";
import { PredictionField } from "@/components/prediction";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { haptics } from "@/lib/haptics";
import { cn } from "@/lib/utils";

const QUESTION_FIELD_MAX_HEIGHT = 90;
const FOCUS_WITHOUT_SCROLL = { preventScroll: true } as const;
const VIEWPORT_VISIBLE_MARGIN = 12;
// Re-measure after the drawer and the on-screen keyboard have settled.
const RELAYOUT_SETTLE_DELAYS = [0, 120, 360, 700];
const KEYBOARD_RESIZE_DEBOUNCE_MS = 80;

// Grow to fit the text up to the cap, then scroll. A fixed rows=1 base keeps the
// card body from moving while the drawer animates.
function growQuestionField(field: HTMLTextAreaElement | null) {
  if (!field) return;
  field.style.height = "auto";
  field.style.height = `${Math.min(QUESTION_FIELD_MAX_HEIGHT, field.scrollHeight)}px`;
  field.style.overflowY = field.scrollHeight > QUESTION_FIELD_MAX_HEIGHT ? "auto" : "hidden";
}

type FollowUpDrawerProps = {
  cardNode: BurrowNode;
  presets: Preset[];
  questionDraft: string;
  onQuestionDraftChange: (nextQuestionDraft: string) => void;
  isOpen: boolean;
  cardElement: RefObject<HTMLDivElement | null>;
  onDrawerOpenChange: (isOpen: boolean) => void;
  onSubmitFollowUp: (
    cardId: string,
    chosenPreset?: Preset,
    questionText?: string,
    predictionText?: string,
    uploadFiles?: File[],
  ) => void;
};

// The per-card ask surface. Draft logic and preset row are shared with the
// selection popover; only the trigger, framing and payload are local.
export function FollowUpDrawer({
  cardNode,
  presets,
  questionDraft,
  onQuestionDraftChange,
  isOpen,
  cardElement,
  onDrawerOpenChange,
  onSubmitFollowUp,
}: FollowUpDrawerProps) {
  const questionField = useRef<HTMLTextAreaElement>(null);
  const drawerHandle = useRef<HTMLButtonElement>(null);
  const { getViewport: getCamera, setViewport: setCamera } = useReactFlow();
  const focusQuestionField = useCallback(
    () => questionField.current?.focus(FOCUS_WITHOUT_SCROLL),
    [],
  );

  // Closing returns focus to the handle, so the keyboard has somewhere to go.
  const closeDrawer = () => {
    onDrawerOpenChange(false);
    requestAnimationFrame(() => drawerHandle.current?.focus(FOCUS_WITHOUT_SCROLL));
  };

  const { predictionDraft, attachmentDraft, submitDraft, handleComposerKeyDown } = useAskDraft({
    questionText: questionDraft,
    presets,
    onDismissComposer: closeDrawer,
    onAttachmentDialogClose: () => requestAnimationFrame(focusQuestionField),
    onSubmitAsk: (submission) => {
      haptics.success();
      onSubmitFollowUp(
        cardNode.id,
        submission.chosenPreset,
        submission.questionText,
        submission.predictionText,
        submission.uploadFiles,
      );
      onQuestionDraftChange("");
      onDrawerOpenChange(false);
    },
  });

  useEffect(() => {
    if (isOpen) haptics.soft();
  }, [isOpen]);

  // The canvas is a transformed, non-scrolling layer, so the browser cannot
  // reveal the input when the keyboard opens. Nudge the camera instead.
  const keepQuestionFieldVisible = useCallback(() => {
    const field = questionField.current;
    if (!field) return;
    const visualViewport = window.visualViewport;
    const visibleTop = (visualViewport?.offsetTop ?? 0) + VIEWPORT_VISIBLE_MARGIN;
    const visibleBottom = visualViewport
      ? visualViewport.offsetTop + visualViewport.height - VIEWPORT_VISIBLE_MARGIN
      : window.innerHeight - VIEWPORT_VISIBLE_MARGIN;
    const fieldRect = field.getBoundingClientRect();
    const cameraShift =
      fieldRect.bottom > visibleBottom
        ? visibleBottom - fieldRect.bottom
        : fieldRect.top < visibleTop
          ? visibleTop - fieldRect.top
          : 0;
    if (Math.abs(cameraShift) < 1) return;
    const camera = getCamera();
    void setCamera({ ...camera, y: camera.y + cameraShift }, { duration: 0 });
  }, [getCamera, setCamera]);

  useEffect(() => {
    growQuestionField(questionField.current);
    if (isOpen) keepQuestionFieldVisible();
  }, [questionDraft, isOpen, keepQuestionFieldVisible]);

  useEffect(() => {
    if (!isOpen) return;
    focusQuestionField();
    // The drawer and the keyboard both reflow after opening. Retry briefly so
    // the final layout, not an intermediate frame, decides the camera.
    const settleTimers = RELAYOUT_SETTLE_DELAYS.map((delayMs) =>
      window.setTimeout(keepQuestionFieldVisible, delayMs),
    );
    let keyboardResizeTimer: number | undefined;
    const scheduleVisibilityCheck = () => {
      window.clearTimeout(keyboardResizeTimer);
      keyboardResizeTimer = window.setTimeout(
        keepQuestionFieldVisible,
        KEYBOARD_RESIZE_DEBOUNCE_MS,
      );
    };
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener("resize", scheduleVisibilityCheck);
    visualViewport?.addEventListener("scroll", scheduleVisibilityCheck);
    window.addEventListener("orientationchange", scheduleVisibilityCheck);
    return () => {
      for (const settleTimer of settleTimers) window.clearTimeout(settleTimer);
      window.clearTimeout(keyboardResizeTimer);
      visualViewport?.removeEventListener("resize", scheduleVisibilityCheck);
      visualViewport?.removeEventListener("scroll", scheduleVisibilityCheck);
      window.removeEventListener("orientationchange", scheduleVisibilityCheck);
    };
  }, [isOpen, focusQuestionField, keepQuestionFieldVisible]);

  return (
    <div
      data-testid={`drawer-${cardNode.id}`}
      className={cn("db-follow-up-drawer", isOpen && "open", questionDraft.trim() && "has-draft")}
    >
      <div className="db-follow-up-clip">
        <motion.div
          className="db-follow-up-panel relative p-2"
          initial={false}
          animate={isOpen ? { y: 0, opacity: 1 } : { y: "-100%", opacity: 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 40 }}
        >
          <BorderBeam
            size={70}
            duration={6}
            borderWidth={1}
            colorFrom="#34d399"
            colorTo="#38bdf8"
          />
          <Textarea
            ref={questionField}
            data-testid={`drawer-input-${cardNode.id}`}
            rows={1}
            value={questionDraft}
            onChange={(event) => onQuestionDraftChange(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            onBlur={() => {
              // The picker dialog takes focus; the drawer stays underneath it.
              if (
                !questionDraft.trim() &&
                !attachmentDraft.isPickerOpen &&
                !cardElement.current?.matches(":hover")
              ) {
                onDrawerOpenChange(false);
              }
            }}
            placeholder="Ask follow-up"
            className="min-h-0 resize-none rounded-none border-0 bg-transparent px-2 py-1 text-sm leading-snug shadow-none focus-visible:ring-0"
          />
          <AttachmentPicker scope={cardNode.id} {...attachmentDraft.picker} className="mt-1" />
          <PredictionField
            prediction={predictionDraft}
            testId={`drawer-prediction-${cardNode.id}`}
            compact
            className="mt-2"
          />
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <AskPresetButtons
              testIdPrefix={`drawer-preset-${cardNode.id}`}
              presets={presets}
              size="xs"
              variant="ghost"
              onPickPreset={submitDraft}
            />
            {/* The only way to send without a Return key. */}
            <Button
              data-testid={`drawer-send-${cardNode.id}`}
              size="xs"
              className="ml-auto"
              onClick={() => submitDraft()}
            >
              Send
            </Button>
          </div>
        </motion.div>
      </div>
      <Button
        ref={drawerHandle}
        type="button"
        variant="ghost"
        data-testid={`drawer-handle-${cardNode.id}`}
        aria-expanded={isOpen}
        aria-controls={`drawer-${cardNode.id}`}
        className="db-follow-up-handle hover:bg-transparent"
        onClick={() => onDrawerOpenChange(true)}
      >
        <span className="db-follow-up-plus">+</span> Ask follow-up
      </Button>
    </div>
  );
}
