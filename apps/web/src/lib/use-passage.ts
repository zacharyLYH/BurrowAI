import { useCallback, useEffect, useState } from "react";

type Stage = "confirm" | "ask";

type Passage = {
  sourceId: string;
  text: string;
  stage: Stage;
  popoverLeft: number;
  popoverTop: number;
  pillLeft: number;
  pillTop: number;
};

// The popover is this wide (see ask-popover); keep it inside the viewport with
// a gutter.
export const POPOVER_WIDTH = 320;
const POPOVER = { width: POPOVER_WIDTH, height: 190, gutter: 12, gap: 8 };
// The confirm pill floats beside the selection, clear of native touch handles
// and of bottom overlays such as the notification prompt. The size is applied
// by ask-popover, so placement here and rendering there cannot drift.
export const PILL_SIZE = { width: 150, height: 36 };
const PILL = { ...PILL_SIZE, gutter: 12, gap: 8 };
// Long enough to finish a drag, short enough to feel live on touch.
const DEBOUNCE = 200;
const ASK_SURFACES = '[data-testid="selection-ask"], [data-testid="ask-popover"]';

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const isAskSurface = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest(ASK_SURFACES));

// Selection is the one ask path on every device: no hover, no right click.
export function usePassageSelection() {
  const [passage, setPassage] = useState<Passage | null>(null);

  const capture = useCallback((sourceId: string) => {
    const selected = window.getSelection();
    const text = selected?.toString().trim();
    if (!text || !selected?.rangeCount) return;

    const rect = selected.getRangeAt(0).getBoundingClientRect();
    const safeTop =
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--db-safe-top"),
      ) || 0;
    const above = rect.top - PILL.gap - PILL.height;
    const below = rect.bottom + PILL.gap;
    const minTop = safeTop + PILL.gutter;
    setPassage({
      sourceId,
      text,
      stage: "confirm",
      popoverLeft: clamp(
        rect.left,
        POPOVER.gutter,
        window.innerWidth - POPOVER.width - POPOVER.gutter,
      ),
      popoverTop: Math.min(rect.bottom + POPOVER.gap, window.innerHeight - POPOVER.height),
      pillLeft: clamp(
        rect.left + rect.width / 2,
        PILL.gutter + PILL.width / 2,
        window.innerWidth - PILL.gutter - PILL.width / 2,
      ),
      // Above the selection unless that would clip under the safe area, then below.
      pillTop:
        above >= minTop
          ? above
          : clamp(below, minTop, window.innerHeight - PILL.height - PILL.gutter),
    });
  }, []);

  const clearPassage = useCallback(() => setPassage(null), []);
  const askPassage = useCallback(
    () => setPassage((current) => current && { ...current, stage: "ask" }),
    [],
  );

  useEffect(() => {
    let timer: number | undefined;
    let dragging = false;

    const commit = () => {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed) return;
      const anchor = selected.anchorNode;
      const element = anchor instanceof Element ? anchor : anchor?.parentElement;
      const sourceId = element?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
      if (sourceId) capture(sourceId);
    };

    // A mouse drag commits when the button comes up; keyboard selection settles
    // after a pause, and touch commits during the press, since the OS builds the
    // selection while the finger is still down.
    const onChange = () => {
      window.clearTimeout(timer);
      if (!dragging) timer = window.setTimeout(commit, DEBOUNCE);
    };
    // A press outside the ask surfaces dismisses the pending passage. A mouse
    // press on a card can still become a selection drag.
    const onDown = (event: PointerEvent) => {
      if (isAskSurface(event.target)) return;
      clearPassage();
      if (event.pointerType !== "mouse") return;
      dragging = true;
      window.clearTimeout(timer);
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      dragging = false;
      if (isAskSurface(event.target)) return;
      // Double- and triple-click build the word or paragraph selection in the
      // mouseup default action, after this handler, and fire no selectionchange.
      // Defer one task so the range exists before it is read.
      window.clearTimeout(timer);
      timer = window.setTimeout(commit, 0);
    };
    const onScroll = () => clearPassage();

    document.addEventListener("selectionchange", onChange);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("scroll", onScroll, true);
      window.clearTimeout(timer);
    };
  }, [capture, clearPassage]);

  return { passage, askPassage, clearPassage };
}
