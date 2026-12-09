import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export type CatchUpStage = "closed" | "speech" | "confirm";

export function CatchUpDialog({
  stage,
  nodeCount,
  burrowTitle,
  onClose,
  onConfirm,
  onOpenSpeechSettings,
}: {
  stage: CatchUpStage;
  nodeCount: number;
  burrowTitle: string;
  onClose: () => void;
  onConfirm: () => void;
  onOpenSpeechSettings: () => void;
}) {
  return (
    <>
      <Dialog open={stage === "speech"} onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          data-testid="recap-speech-prompt"
          aria-describedby={undefined}
          className="top-1/2 w-[400px] -translate-y-1/2 p-4"
        >
          <DialogTitle className="text-sm font-semibold">Catch up needs a voice</DialogTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            A recap is a short two-host podcast of this whole burrow. Add a speech endpoint
            in Settings → Providers → Speech, then Catch up can read it aloud.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button data-testid="recap-speech-cancel" size="sm" variant="ghost" onClick={onClose}>
              Not now
            </Button>
            <Button data-testid="recap-speech-settings" size="sm" onClick={onOpenSpeechSettings}>
              Open speech settings
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={stage === "confirm"} onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          data-testid="recap-confirm"
          aria-describedby={undefined}
          className="top-1/2 w-[440px] -translate-y-1/2 p-4"
        >
          <DialogTitle className="text-sm font-semibold">
            Turn this whole burrow into a podcast?
          </DialogTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Catch up reads all {nodeCount} cards in “{burrowTitle}”, connects the branches,
            and saves a new audio recap. It can take a few minutes; you can keep working.
            Each run is a new recap — older ones stay.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button data-testid="recap-confirm-cancel" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button data-testid="recap-confirm-start" size="sm" onClick={onConfirm}>
              Generate recap
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
