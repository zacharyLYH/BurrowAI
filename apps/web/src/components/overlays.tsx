import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { NewPageIcon } from "@/components/new-page-icon";

const SHORTCUT_ROWS: [string, string][] = [
  ["⌘K / Ctrl+K", "Search cards and run commands"],
  ["?", "This list"],
  ["Esc", "Close palette, settings, popover or drawer"],
  ["1–3", "Submit a preset from the popover or drawer"],
  ["Shift+drag", "Move a whole branch"],
];

export function Shortcuts({
  isOpen,
  onDismiss,
}: {
  isOpen: boolean;
  onDismiss: () => void;
}) {
  return (
    <Dialog open={isOpen} onOpenChange={(nextOpen) => !nextOpen && onDismiss()}>
      <DialogContent
        data-testid="shortcuts"
        aria-label="Keyboard shortcuts"
        className="top-1/2 w-[400px] -translate-y-1/2 p-4"
      >
        <DialogTitle className="mb-2 text-sm font-semibold">Shortcuts</DialogTitle>
        <dl>
          {SHORTCUT_ROWS.map(([shortcutKeys, shortcutAction]) => (
            <div key={shortcutKeys} className="db-shortcut-row">
              <dt>{shortcutKeys}</dt>
              <dd>{shortcutAction}</dd>
            </div>
          ))}
        </dl>
        <Button size="xs" variant="outline" className="mt-3" onClick={onDismiss}>
          Close
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function EmptyCanvas({ onCreateBurrow }: { onCreateBurrow: () => void }) {
  return (
    <div data-testid="empty-canvas" className="flex h-full items-center justify-center px-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-sm text-muted-foreground">Nothing on this canvas yet.</p>
        <Button data-testid="empty-new-burrow" size="sm" onClick={onCreateBurrow}>
          <NewPageIcon />
          New burrow
        </Button>
      </div>
    </div>
  );
}
