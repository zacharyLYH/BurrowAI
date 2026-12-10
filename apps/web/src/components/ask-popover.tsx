import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { Preset } from "@burrowai/types";
import { AskPresetButtons, growComposerField, useAskDraft } from "@/components/ask-composer";
import { PredictionField } from "@/components/prediction";
import { PILL_SIZE, POPOVER_WIDTH } from "@/lib/use-passage";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

const QUESTION_FIELD_MAX_HEIGHT = 100;

type AskPopoverProps = {
  quotedPassage: string;
  presets: Preset[];
  placementStyle: CSSProperties;
  onSubmitAsk: (
    questionText: string,
    chosenPreset?: Preset,
    predictionText?: string,
  ) => void;
  onDismissPopover: () => void;
};

// Floats next to a text selection and asks about that passage. The draft,
// keyboard contract and preset row are shared with the card drawer.
export function AskPopover({
  quotedPassage,
  presets,
  placementStyle,
  onSubmitAsk,
  onDismissPopover,
}: AskPopoverProps) {
  const [questionText, setQuestionText] = useState("");
  const popoverElement = useRef<HTMLDivElement>(null);
  const questionField = useRef<HTMLTextAreaElement>(null);
  const preferredTop = typeof placementStyle.top === "number" ? placementStyle.top : 0;
  const [clampedTop, setClampedTop] = useState(preferredTop);
  const { predictionDraft, submitDraft, handleComposerKeyDown } = useAskDraft({
    questionText,
    presets,
    onDismissComposer: onDismissPopover,
    onSubmitAsk: (submission) =>
      onSubmitAsk(submission.questionText, submission.chosenPreset, submission.predictionText),
  });

  useEffect(() => setClampedTop(preferredTop), [preferredTop]);

  // A keyboard shrinks the visible viewport rather than the layout; keep the
  // whole dialog reachable by moving it up as space disappears.
  const fitIntoViewport = useCallback(() => {
    const element = popoverElement.current;
    if (!element) return;
    const visualViewport = window.visualViewport;
    const safeAreaTop =
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--db-safe-top"),
      ) || 0;
    const visibleTop = (visualViewport?.offsetTop ?? 0) + safeAreaTop + 12;
    const visibleBottom =
      (visualViewport ? visualViewport.offsetTop + visualViewport.height : window.innerHeight) - 12;
    setClampedTop(Math.max(visibleTop, Math.min(preferredTop, visibleBottom - element.offsetHeight)));
  }, [preferredTop]);

  useEffect(() => {
    fitIntoViewport();
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener("resize", fitIntoViewport);
    visualViewport?.addEventListener("scroll", fitIntoViewport);
    window.addEventListener("resize", fitIntoViewport);
    return () => {
      visualViewport?.removeEventListener("resize", fitIntoViewport);
      visualViewport?.removeEventListener("scroll", fitIntoViewport);
      window.removeEventListener("resize", fitIntoViewport);
    };
  }, [fitIntoViewport]);

  // Enter adds a newline, so the field grows and the popover re-clamps.
  useEffect(() => {
    growComposerField(questionField.current, QUESTION_FIELD_MAX_HEIGHT);
    fitIntoViewport();
  }, [questionText, fitIntoViewport]);

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onDismissPopover} />
      <Card
        ref={popoverElement}
        data-testid="ask-popover"
        style={{ ...placementStyle, top: clampedTop, width: POPOVER_WIDTH }}
        className="fixed z-50 gap-0 rounded-lg p-3 shadow-lg"
      >
        <BorderBeam size={120} duration={5} borderWidth={3} colorFrom="#10b981" colorTo="#0ea5e9" />
        <p className="mb-2 line-clamp-2 text-xs text-muted-foreground">"{quotedPassage}"</p>
        <Textarea
          ref={questionField}
          autoFocus
          data-testid="ask-input"
          rows={1}
          value={questionText}
          onChange={(event) => setQuestionText(event.target.value)}
          onKeyDown={handleComposerKeyDown}
          placeholder="Ask about selection"
          className="min-h-0 resize-none py-1.5 text-sm leading-snug"
        />
        <PredictionField
          prediction={predictionDraft}
          testId="ask-prediction"
          compact
          className="mt-2"
        />
        <div className="mt-2 flex flex-wrap gap-1">
          <AskPresetButtons
            testIdPrefix="ask-preset"
            presets={presets}
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onPickPreset={submitDraft}
          />
          <Button
            data-testid="ask-submit"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => submitDraft()}
          >
            Ask
          </Button>
        </div>
      </Card>
    </>
  );
}

// The confirm pill that opens the popover, sized and placed by use-passage.
export function SelectionAsk({
  placementStyle,
  onConfirmAsk,
}: {
  placementStyle: CSSProperties;
  onConfirmAsk: () => void;
}) {
  return (
    <Button
      type="button"
      data-testid="selection-ask"
      onClick={onConfirmAsk}
      className="fixed z-50 -translate-x-1/2 rounded-full bg-foreground text-sm font-medium text-background shadow-lg hover:bg-foreground/90 active:scale-95"
      style={{ ...placementStyle, ...PILL_SIZE }}
    >
      Ask about this
    </Button>
  );
}
