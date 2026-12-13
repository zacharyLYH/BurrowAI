import { useId, useState, type ReactNode } from "react";
import type { NodeStatus } from "@burrowai/types";
import { Markdown } from "@/components/markdown";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { PredictionInput } from "@/lib/use-prediction";
import { cn } from "@/lib/utils";

const PREDICTION_STATUS: Record<NodeStatus, { label: string; note: string }> = {
  pending: { label: "Waiting", note: "The gap explanation follows the answer." },
  answered: { label: "Ready", note: "No gap explanation this time." },
  stopped: { label: "Stopped", note: "The gap explanation was stopped." },
  failed: { label: "Failed", note: "The gap explanation didn’t finish. Retry the card." },
};

function PredictionDisclosure({
  isExpanded,
  onExpandedChange,
  triggerLabel,
  statusBadge,
  testId,
  className,
  triggerClassName,
  contentClassName,
  children,
}: {
  isExpanded: boolean;
  onExpandedChange: (isExpanded: boolean) => void;
  triggerLabel: ReactNode;
  statusBadge?: ReactNode;
  testId: string;
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  return (
    <Accordion
      type="single"
      collapsible
      value={isExpanded ? "prediction" : ""}
      onValueChange={(nextValue) => onExpandedChange(nextValue === "prediction")}
      className={className}
    >
      <AccordionItem value="prediction" className="border-b-0">
        <AccordionTrigger data-testid={testId} className={triggerClassName}>
          <span className="flex items-center gap-1.5">
            {triggerLabel}
            {statusBadge}
          </span>
        </AccordionTrigger>
        <AccordionContent className={contentClassName}>{children}</AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

export function PredictionField({
  prediction,
  testId,
  compact = false,
  className,
}: {
  prediction: PredictionInput;
  testId: string;
  compact?: boolean;
  className?: string;
}) {
  const fieldId = useId();
  return (
    <PredictionDisclosure
      isExpanded={prediction.isEditorOpen}
      onExpandedChange={prediction.setEditorOpen}
      triggerLabel={prediction.predictionText.trim() ? "Prediction added" : "Add a prediction"}
      statusBadge={<Badge variant="outline">Optional</Badge>}
      testId={`${testId}-toggle`}
      className={className}
      triggerClassName="py-1 text-xs font-medium normal-case tracking-normal"
      contentClassName="pb-0"
    >
      <p className="mb-2 text-xs leading-snug text-muted-foreground">
        Write what you expect. Once the answer arrives, BurrowAI shows where your guess was
        close or off. It won’t rewrite the answer.
      </p>
      <label
        htmlFor={fieldId}
        className="mb-1 block text-xs font-medium text-muted-foreground"
      >
        Your prediction
      </label>
      <Textarea
        id={fieldId}
        data-testid={testId}
        value={prediction.predictionText}
        rows={2}
        placeholder="What do you expect the answer to be?"
        className={cn("resize-none", compact ? "min-h-0 text-xs" : "text-sm")}
        onChange={(changeEvent) =>
          prediction.setPredictionText(changeEvent.target.value)
        }
      />
    </PredictionDisclosure>
  );
}

export function PredictionPanel({
  id: cardId,
  prediction: predictionText,
  gap: gapMarkdown,
  status: cardStatus,
}: {
  id: string;
  prediction: string;
  gap: string;
  status: NodeStatus;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const trimmedGap = gapMarkdown.trim();
  const { label: statusLabel, note: statusNote } = PREDICTION_STATUS[cardStatus];

  return (
    <Card data-testid={`prediction-${cardId}`} className="db-prediction mt-1.5 gap-0 py-0">
      <PredictionDisclosure
        isExpanded={isExpanded}
        onExpandedChange={setIsExpanded}
        triggerLabel="Prediction"
        statusBadge={<Badge variant="outline">{statusLabel}</Badge>}
        testId={`prediction-toggle-${cardId}`}
        triggerClassName="px-3 py-2 text-[10px]"
        contentClassName="px-3"
      >
        <div className="space-y-2">
          <div>
            <p className="db-prediction-label">Your prediction</p>
            <p data-testid={`prediction-text-${cardId}`} className="whitespace-pre-wrap text-sm">
              {predictionText}
            </p>
          </div>
          <div>
            <p className="db-prediction-label">Where your guess differed</p>
            <div
              data-testid={`prediction-gap-${cardId}`}
              className="db-prediction-gap nodrag nopan nowheel overscroll-contain"
            >
              {trimmedGap ? (
                <>
                  <Markdown text={trimmedGap} />
                  {cardStatus === "pending" && (
                    <span data-testid={`gap-caret-${cardId}`} className="db-caret" />
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">{statusNote}</p>
              )}
            </div>
          </div>
        </div>
      </PredictionDisclosure>
    </Card>
  );
}
