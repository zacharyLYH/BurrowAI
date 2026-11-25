import { useId, useState, type ReactNode } from "react";
import type { NodeStatus } from "@deepburrow/types";
import { Markdown } from "@/components/markdown";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { PredictionInput } from "@/lib/use-prediction";
import { cn } from "@/lib/utils";

const STATUS: Record<NodeStatus, { label: string; note: string }> = {
  pending: { label: "Waiting", note: "The gap explanation follows the answer." },
  answered: { label: "Ready", note: "No gap explanation was produced." },
  stopped: { label: "Stopped", note: "The gap explanation was stopped." },
  failed: { label: "Failed", note: "The gap explanation didn’t finish. Retry the card." },
};

function PredictionDisclosure({
  open,
  onOpenChange,
  label,
  meta,
  testId,
  className,
  triggerClassName,
  contentClassName,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: ReactNode;
  meta?: ReactNode;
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
      value={open ? "prediction" : ""}
      onValueChange={(next) => onOpenChange(next === "prediction")}
      className={className}
    >
      <AccordionItem value="prediction" className="border-b-0">
        <AccordionTrigger data-testid={testId} className={triggerClassName}>
          <span className="flex items-center gap-1.5">
            {label}
            {meta}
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
  const id = useId();
  return (
    <PredictionDisclosure
      open={prediction.open}
      onOpenChange={prediction.setOpen}
      label={prediction.value.trim() ? "Prediction added" : "Add a prediction"}
      meta={<Badge variant="outline">Optional</Badge>}
      testId={`${testId}-toggle`}
      className={className}
      triggerClassName="py-1 text-xs font-medium normal-case tracking-normal"
      contentClassName="pb-0"
    >
      <p className="mb-2 text-xs leading-snug text-muted-foreground">
        Write what you expect. After the answer, DeepBurrow explains where your prediction was
        close or off. It does not change the answer.
      </p>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">
        Your prediction
      </label>
      <Textarea
        id={id}
        data-testid={testId}
        value={prediction.value}
        rows={2}
        placeholder="What do you expect the answer to be?"
        className={cn("resize-none", compact ? "min-h-0 text-xs" : "text-sm")}
        onChange={(event) => prediction.setValue(event.target.value)}
      />
    </PredictionDisclosure>
  );
}

export function PredictionPanel({
  id,
  prediction,
  gap,
  status,
}: {
  id: string;
  prediction: string;
  gap: string;
  status: NodeStatus;
}) {
  const [open, setOpen] = useState(false);
  const gapText = gap.trim();

  return (
    <Card data-testid={`prediction-${id}`} className="db-prediction mt-1.5 gap-0 py-0">
      <PredictionDisclosure
        open={open}
        onOpenChange={setOpen}
        label="Prediction"
        meta={<Badge variant="outline">{STATUS[status].label}</Badge>}
        testId={`prediction-toggle-${id}`}
        triggerClassName="px-3 py-2 text-[10px]"
        contentClassName="px-3"
      >
        <div className="space-y-2">
          <div>
            <p className="db-prediction-label">Your prediction</p>
            <p data-testid={`prediction-text-${id}`} className="whitespace-pre-wrap text-sm">
              {prediction}
            </p>
          </div>
          <div>
            <p className="db-prediction-label">Where the answer differed</p>
            <div data-testid={`prediction-gap-${id}`} className="db-prediction-gap">
              {gapText ? (
                <>
                  <Markdown text={gapText} />
                  {status === "pending" && (
                    <span data-testid={`gap-caret-${id}`} className="db-caret" />
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">{STATUS[status].note}</p>
              )}
            </div>
          </div>
        </div>
      </PredictionDisclosure>
    </Card>
  );
}
