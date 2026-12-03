import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useReactFlow } from "@xyflow/react";
import { motion } from "motion/react";
import type { Node as BurrowNode, Preset } from "@burrowai/types";
import { AttachmentPicker } from "@/components/attach-dialog";
import { PredictionField } from "@/components/prediction";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { haptics } from "@/lib/haptics";
import { presetFromKey } from "@/lib/settings";
import { useAttachments } from "@/lib/use-attachments";
import { usePredictionInput } from "@/lib/use-prediction";
import { cn, isTouch } from "@/lib/utils";

const MAX_INPUT_HEIGHT = 90;
const FOCUS = { preventScroll: true } as const;
const VISIBLE_MARGIN = 12;
// Re-measure after the drawer and the on-screen keyboard have settled.
const SETTLE_MS = [0, 120, 360, 700];
const RESIZE_DEBOUNCE_MS = 80;

// Grow to fit the text up to the cap, then scroll. A fixed rows=1 base keeps the
// card body from moving while the drawer animates.
function autoGrow(textarea: HTMLTextAreaElement | null) {
  if (!textarea) return;
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(MAX_INPUT_HEIGHT, textarea.scrollHeight)}px`;
  textarea.style.overflowY = textarea.scrollHeight > MAX_INPUT_HEIGHT ? "auto" : "hidden";
}

type FollowUpDrawerProps = {
  item: BurrowNode;
  presets: Preset[];
  text: string;
  onTextChange: (text: string) => void;
  open: boolean;
  card: RefObject<HTMLDivElement | null>;
  onOpenChange: (open: boolean) => void;
  onFollowUp: (
    id: string,
    preset?: Preset,
    text?: string,
    prediction?: string,
    files?: File[],
  ) => void;
};

export function FollowUpDrawer({
  item,
  presets,
  text,
  onTextChange,
  open,
  card,
  onOpenChange,
  onFollowUp,
}: FollowUpDrawerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const { getViewport, setViewport } = useReactFlow();
  const prediction = usePredictionInput();
  const focusInput = useCallback(() => input.current?.focus(FOCUS), []);
  const attachments = useAttachments(() => requestAnimationFrame(focusInput));

  // The spring snap is the moment the drawer lands; give it a soft tick.
  useEffect(() => {
    if (open) haptics.soft();
  }, [open]);

  // The canvas is a transformed, non-scrolling layer, so the browser cannot
  // reveal the input when the keyboard opens. Nudge the camera instead.
  const keepInputVisible = useCallback(() => {
    const field = input.current;
    if (!field) return;
    const viewport = window.visualViewport;
    const top = (viewport?.offsetTop ?? 0) + VISIBLE_MARGIN;
    const bottom = viewport
      ? viewport.offsetTop + viewport.height - VISIBLE_MARGIN
      : window.innerHeight - VISIBLE_MARGIN;
    const rect = field.getBoundingClientRect();
    const delta = rect.bottom > bottom ? bottom - rect.bottom : rect.top < top ? top - rect.top : 0;
    if (Math.abs(delta) < 1) return;
    const camera = getViewport();
    void setViewport({ ...camera, y: camera.y + delta }, { duration: 0 });
  }, [getViewport, setViewport]);

  useEffect(() => {
    autoGrow(input.current);
    if (open) keepInputVisible();
  }, [text, open, keepInputVisible]);

  useEffect(() => {
    if (!open) return;
    focusInput();
    // The drawer and the keyboard both reflow after opening. Retry briefly so
    // the final layout, not an intermediate frame, decides the camera.
    const timers = SETTLE_MS.map((ms) => window.setTimeout(keepInputVisible, ms));
    let resizeTimer: number | undefined;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(keepInputVisible, RESIZE_DEBOUNCE_MS);
    };
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", onResize);
    viewport?.addEventListener("scroll", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      window.clearTimeout(resizeTimer);
      viewport?.removeEventListener("resize", onResize);
      viewport?.removeEventListener("scroll", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, [open, focusInput, keepInputVisible]);

  const close = () => {
    onOpenChange(false);
    requestAnimationFrame(() => handle.current?.focus(FOCUS));
  };

  const submit = (preset?: Preset) => {
    if (!text.trim() && !preset) return;
    haptics.success();
    onFollowUp(item.id, preset, text, prediction.submitValue, attachments.submitFiles);
    attachments.clear();
    onTextChange("");
    prediction.reset();
    onOpenChange(false);
  };

  return (
    <div
      data-testid={`drawer-${item.id}`}
      className={cn("db-follow-up-drawer", open && "open", text.trim() && "has-draft")}
    >
      <div className="db-follow-up-clip">
        <motion.div
          className="db-follow-up-panel p-2"
          initial={false}
          animate={open ? { y: 0, opacity: 1 } : { y: "-100%", opacity: 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 40 }}
        >
          <Textarea
            ref={input}
            data-testid={`drawer-input-${item.id}`}
            rows={1}
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                close();
              }
              // A phone keyboard only types: Return is a newline and digits are
              // text. Sending is the Send button's job there.
              if (isTouch()) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
              // Digits pick a preset only when the box is empty, so numbers type.
              const preset = presetFromKey(event.key, text, presets);
              if (preset) {
                event.preventDefault();
                submit(preset);
              }
            }}
            onBlur={() => {
              // The picker dialog takes focus; the drawer stays underneath it.
              if (!text.trim() && !attachments.dialogOpen && !card.current?.matches(":hover")) {
                onOpenChange(false);
              }
            }}
            placeholder="Ask follow-up"
            className="min-h-0 resize-none rounded-none border-0 bg-transparent px-2 py-1 text-sm leading-snug shadow-none focus-visible:ring-0"
          />
          <AttachmentPicker scope={item.id} {...attachments.picker} className="mt-1" />
          <PredictionField
            prediction={prediction}
            testId={`drawer-prediction-${item.id}`}
            compact
            className="mt-2"
          />
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {presets.map((preset, index) => (
              <Button
                key={`${preset.label}-${index}`}
                data-testid={`drawer-preset-${item.id}-${index}`}
                size="xs"
                variant="ghost"
                onClick={() => submit(preset)}
              >
                {index + 1} {preset.label}
              </Button>
            ))}
            {/* The only way to send without a Return key. */}
            <Button
              data-testid={`drawer-send-${item.id}`}
              size="xs"
              className="ml-auto"
              onClick={() => submit()}
            >
              Send
            </Button>
          </div>
        </motion.div>
      </div>
      <Button
        ref={handle}
        type="button"
        variant="ghost"
        data-testid={`drawer-handle-${item.id}`}
        aria-expanded={open}
        aria-controls={`drawer-${item.id}`}
        className="db-follow-up-handle hover:bg-transparent"
        onClick={() => onOpenChange(true)}
      >
        <span className="db-follow-up-plus">+</span> Ask follow-up
      </Button>
    </div>
  );
}
