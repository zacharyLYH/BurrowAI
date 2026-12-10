import { useCallback, useEffect, useState } from "react";

type PassageStep = "confirm" | "ask";

type PendingPassage = {
  sourceCardId: string;
  quotedText: string;
  step: PassageStep;
  popoverLeft: number;
  popoverTop: number;
  pillLeft: number;
  pillTop: number;
};

// The popover is this wide (see ask-popover); keep it inside the viewport with
// a gutter.
export const POPOVER_WIDTH = 320;
const POPOVER_PLACEMENT = { width: POPOVER_WIDTH, height: 190, gutter: 12, gap: 8 };
// The confirm pill floats under the selection, clear of native touch handles.
// The size is applied by ask-popover, so placement here and rendering there
// cannot drift.
export const PILL_SIZE = { width: 150, height: 36 };
const PILL_PLACEMENT = { ...PILL_SIZE, gutter: 12, gap: 8 };
// Long enough to finish a drag, short enough to feel live on touch.
const SELECTION_SETTLE_MS = 200;
const ASK_SURFACE_SELECTOR = '[data-testid="selection-ask"], [data-testid="ask-popover"]';

const clampToRange = (candidate: number, minimum: number, maximum: number) =>
  Math.min(Math.max(candidate, minimum), maximum);

const isInsideAskSurface = (eventTarget: EventTarget | null) =>
  eventTarget instanceof Element && Boolean(eventTarget.closest(ASK_SURFACE_SELECTOR));

type Placement = { left: number; top: number };

// A phone's selection menu takes the band above the selection and flips below
// only when it has no room above. So the pill goes below the selection, then
// beside it (right, then left), then the bottom edge.
function placePill(
  selectionRect: DOMRect,
  visibleTop: number,
  visibleBottom: number,
): Placement {
  const { width: pillWidth, height: pillHeight, gap, gutter } = PILL_PLACEMENT;
  const minimumLeft = gutter + pillWidth / 2;
  const maximumLeft = window.innerWidth - minimumLeft;
  const centeredLeft = clampToRange(
    selectionRect.left + selectionRect.width / 2,
    minimumLeft,
    maximumLeft,
  );
  const belowTop = selectionRect.bottom + gap;
  const selectionMenuIsAbove = selectionRect.top - gap - pillHeight >= visibleTop;
  if (selectionMenuIsAbove && belowTop <= visibleBottom) {
    return { left: centeredLeft, top: belowTop };
  }
  const rightOfSelection = selectionRect.right + gap + pillWidth / 2;
  const leftOfSelection = selectionRect.left - gap - pillWidth / 2;
  if (rightOfSelection <= maximumLeft || leftOfSelection >= minimumLeft) {
    return {
      left: rightOfSelection <= maximumLeft ? rightOfSelection : leftOfSelection,
      top: clampToRange(selectionRect.top, visibleTop, visibleBottom),
    };
  }
  return { left: centeredLeft, top: visibleBottom };
}

// Selection is the one ask path on every device: no hover, no right click.
export function usePassageSelection() {
  const [pendingPassage, setPendingPassage] = useState<PendingPassage | null>(null);

  const captureSelection = useCallback((sourceCardId: string) => {
    const selection = window.getSelection();
    const quotedText = selection?.toString().trim();
    if (!quotedText || !selection?.rangeCount) return;

    const selectionRect = selection.getRangeAt(0).getBoundingClientRect();
    const documentStyle = getComputedStyle(document.documentElement);
    const readInset = (propertyName: string) =>
      Number.parseFloat(documentStyle.getPropertyValue(propertyName)) || 0;
    const safeTop = readInset("--db-safe-top");
    const safeBottom = readInset("--db-safe-bottom");
    const pill = placePill(
      selectionRect,
      safeTop + PILL_PLACEMENT.gutter,
      window.innerHeight - safeBottom - PILL_PLACEMENT.gutter - PILL_PLACEMENT.height,
    );
    setPendingPassage({
      sourceCardId,
      quotedText,
      step: "confirm",
      popoverLeft: clampToRange(
        selectionRect.left,
        POPOVER_PLACEMENT.gutter,
        window.innerWidth - POPOVER_PLACEMENT.width - POPOVER_PLACEMENT.gutter,
      ),
      popoverTop: Math.min(
        selectionRect.bottom + POPOVER_PLACEMENT.gap,
        window.innerHeight - POPOVER_PLACEMENT.height,
      ),
      pillLeft: pill.left,
      pillTop: pill.top,
    });
  }, []);

  const dismissPassage = useCallback(() => setPendingPassage(null), []);
  const openPassageAsk = useCallback(
    () => setPendingPassage((currentPassage) => currentPassage && { ...currentPassage, step: "ask" }),
    [],
  );

  useEffect(() => {
    let settleTimer: number | undefined;
    let isMousePressed = false;
    // A mouse press only counts as a selection gesture when it starts on a card;
    // a press on an edge or the canvas must never commit a passage.
    let pressBeganInCard = false;

    const commitSelection = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      const anchorNode = selection.anchorNode;
      const anchorElement =
        anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
      const sourceCardId = anchorElement?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
      if (sourceCardId) captureSelection(sourceCardId);
    };

    // A mouse drag commits when the button comes up; keyboard selection settles
    // after a pause, and touch commits during the press, since the OS builds the
    // selection while the finger is still down.
    const handleSelectionChange = () => {
      window.clearTimeout(settleTimer);
      if (!isMousePressed) settleTimer = window.setTimeout(commitSelection, SELECTION_SETTLE_MS);
    };
    // A press outside the ask surfaces dismisses the pending passage. A mouse
    // press on a card can still become a selection drag.
    const handlePointerDown = (pointerEvent: PointerEvent) => {
      if (isInsideAskSurface(pointerEvent.target)) return;
      dismissPassage();
      if (pointerEvent.pointerType !== "mouse") return;
      // The pointerup commit re-reads the range, so dismissing the pill must
      // also clear the selection or the same passage comes straight back.
      window.getSelection()?.removeAllRanges();
      pressBeganInCard =
        pointerEvent.target instanceof Element &&
        Boolean(pointerEvent.target.closest("[data-card-id]"));
      isMousePressed = true;
      window.clearTimeout(settleTimer);
    };
    const handlePointerUp = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerType !== "mouse") return;
      isMousePressed = false;
      if (isInsideAskSurface(pointerEvent.target)) return;
      // Only a gesture that began on a card can select card text. Releasing on
      // an edge or the canvas (e.g. a double-click on an arrow) must not commit
      // a leftover selection.
      if (!pressBeganInCard) return;
      pressBeganInCard = false;
      // Double- and triple-click build the word or paragraph selection in the
      // mouseup default action, after this handler, and fire no selectionchange.
      // Defer one task so the range exists before it is read.
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(commitSelection, 0);
    };
    // Scrolling dismisses the confirm pill, but not the ask popover: focusing
    // its input opens the keyboard and pans the page on a phone, and treating
    // that pan as a canvas scroll unmounts the dialog the tap just opened.
    const dismissOnScroll = () =>
      setPendingPassage((currentPassage) =>
        currentPassage?.step === "confirm" ? null : currentPassage,
      );

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("scroll", dismissOnScroll, true);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("scroll", dismissOnScroll, true);
      window.clearTimeout(settleTimer);
    };
  }, [captureSelection, dismissPassage]);

  return { pendingPassage, openPassageAsk, dismissPassage };
}
