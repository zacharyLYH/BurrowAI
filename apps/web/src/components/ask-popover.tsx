import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Preset } from "@burrowai/types";
import { PredictionField } from "@/components/prediction";
import { presetFromKey } from "@/lib/settings";
import { usePredictionInput } from "@/lib/use-prediction";
import { isTouch } from "@/lib/utils";
import { PILL_SIZE, POPOVER_WIDTH } from "@/lib/use-passage";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Props = {
  text: string;
  presets: Preset[];
  style: CSSProperties;
  onAsk: (question: string, preset?: Preset, prediction?: string) => void;
  onClose: () => void;
};

export function AskPopover({ text, presets, style, onAsk, onClose }: Props) {
  const [question, setQuestion] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const baseTop = typeof style.top === "number" ? style.top : 0;
  const [top, setTop] = useState(baseTop);
  const prediction = usePredictionInput();

  useEffect(() => setTop(baseTop), [baseTop]);

  // A keyboard shrinks the visible viewport rather than the layout; keep the
  // whole dialog reachable by moving it up as space disappears.
  useEffect(() => {
    const fit = () => {
      const element = card.current;
      if (!element) return;
      const viewport = window.visualViewport;
      const safeTop =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--db-safe-top"),
        ) || 0;
      const visibleTop = (viewport?.offsetTop ?? 0) + safeTop + 12;
      const visibleBottom = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 12;
      setTop(Math.max(visibleTop, Math.min(baseTop, visibleBottom - element.offsetHeight)));
    };
    fit();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    window.addEventListener("resize", fit);
    return () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
    };
  }, [baseTop]);
  const submit = (preset?: Preset) => {
    if (!question.trim() && !preset) return;
    onAsk(question, preset, prediction.submitValue);
  };

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <Card
        ref={card}
        data-testid="ask-popover"
        style={{ ...style, top, width: POPOVER_WIDTH }}
        className="fixed z-50 gap-0 rounded-lg p-3 shadow-lg"
      >
        <p className="mb-2 line-clamp-2 text-xs text-muted-foreground">"{text}"</p>
        <Input
          autoFocus
          data-testid="ask-input"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
            // A phone keyboard only types: Return is a newline and digits are
            // text. Ask is the send button there.
            if (isTouch()) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
            // Digits pick a preset only when the box is empty, so numbers type.
            const preset = presetFromKey(event.key, question, presets);
            if (preset) {
              event.preventDefault();
              submit(preset);
            }
          }}
          placeholder="Ask about selection"
          className="h-8"
        />
        <PredictionField prediction={prediction} testId="ask-prediction" compact className="mt-2" />
        <div className="mt-2 flex flex-wrap gap-1">
          {presets.map((preset, index) => (
            <Button
              key={`${preset.label}-${index}`}
              data-testid={`ask-preset-${index}`}
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              onClick={() => submit(preset)}
            >
              {index + 1} {preset.label}
            </Button>
          ))}
          <Button data-testid="ask-submit" size="sm" className="h-7 px-2 text-xs" onClick={() => submit()}>
            Ask
          </Button>
        </div>
      </Card>
    </>
  );
}

export function SelectionAsk({ style, onAsk }: { style: CSSProperties; onAsk: () => void }) {
  return (
    <Button
      type="button"
      data-testid="selection-ask"
      onClick={onAsk}
      className="fixed z-50 -translate-x-1/2 rounded-full bg-foreground text-sm font-medium text-background shadow-lg hover:bg-foreground/90 active:scale-95"
      style={{ ...style, ...PILL_SIZE }}
    >
      Ask about this
    </Button>
  );
}
