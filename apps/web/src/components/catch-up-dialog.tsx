import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export type CatchUpStage = "closed" | "speech";

// Catch up opens the recap sidebar directly; only a missing voice needs a
// dialog first. Everything that starts a generation lives inside the sidebar.
export function CatchUpDialog({
  stage,
  onClose,
  onOpenSpeechSettings,
}: {
  stage: CatchUpStage;
  onClose: () => void;
  onOpenSpeechSettings: () => void;
}) {
  return (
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
  );
}
