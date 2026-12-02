import { useRef, useState } from "react";
import {
  DefaultToolbar,
  Tldraw,
  type Editor,
  type TLComponents,
  type TLUiOverrides,
} from "tldraw";
import "tldraw/tldraw.css";
import { MAX_ASSET_BYTES } from "@burrowai/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

const MAX_DIMENSION = 2048;
const QUALITY = 0.9;
const PADDING = 24;

// One page, no navigation chrome, and only the tools a sketch needs.
const TOOL_IDS = [
  "select",
  "draw",
  "eraser",
  "arrow",
  "text",
  "line",
  "rectangle",
  "ellipse",
  "triangle",
  "diamond",
] as const;

// On desktop every sketch tool fits on the toolbar instead of hiding behind
// "More". Colours, line styles (solid, dotted, dashed) and sizes live in the
// style panel, and the select tool carries marquee selection and resize handles.
const Toolbar = () => <DefaultToolbar maxItems={TOOL_IDS.length} />;

const COMPONENTS: TLComponents = {
  ActionsMenu: null,
  ContextMenu: null,
  CursorChatBubble: null,
  DebugMenu: null,
  DebugPanel: null,
  FollowingIndicator: null,
  HelpMenu: null,
  HelperButtons: null,
  KeyboardShortcutsDialog: null,
  MainMenu: null,
  MenuPanel: null,
  Minimap: null,
  NavigationPanel: null,
  PageMenu: null,
  PeopleMenu: null,
  QuickActions: null,
  RichTextToolbar: null,
  SharePanel: null,
  Toolbar,
  UserPresenceEditor: null,
  ZoomMenu: null,
};
const OVERRIDES: TLUiOverrides = {
  tools: (_editor, tools) => {
    const kept: typeof tools = {};
    for (const id of TOOL_IDS) {
      if (tools[id]) kept[id] = tools[id];
    }
    return kept;
  },
};
const OPTIONS = { maxPages: 1 };
// A tldraw license key removes the watermark; without one, tldraw keeps it.
const LICENSE_KEY = import.meta.env.VITE_TLDRAW_LICENSE_KEY;

const exportDrawing = async (editor: Editor): Promise<File> => {
  const shapes = [...editor.getCurrentPageShapeIds()];
  if (shapes.length === 0) throw new Error("Draw something first.");

  const bounds = editor.getCurrentPageBounds();
  const widest = Math.max(bounds?.width ?? 0, bounds?.height ?? 0) + PADDING * 2;
  const scale = widest > MAX_DIMENSION ? MAX_DIMENSION / widest : 1;
  const { blob } = await editor.toImage(shapes, {
    format: "jpeg",
    background: true,
    darkMode: false,
    padding: PADDING,
    pixelRatio: 1,
    quality: QUALITY,
    scale,
  });
  if (blob.size > MAX_ASSET_BYTES) throw new Error("The drawing is too large.");
  const now = Date.now();
  return new File([blob], `drawing-${now}.jpg`, {
    type: "image/jpeg",
    lastModified: now,
  });
};

type Props = {
  onAdd: (file: File) => void;
  onClose: () => void;
};

export default function DrawingDialog({ onAdd, onClose }: Props) {
  const editor = useRef<Editor | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);

  const copy = () => {
    const next = editor.current;
    if (!next) return;
    const ids = next.getSelectedShapeIds();
    if (ids.length === 0) return;
    next.duplicateShapes(ids, { x: 24, y: 24 });
    next.setCurrentTool("select");
  };

  const add = async () => {
    if (!editor.current || busy) return;
    setBusy(true);
    setError("");
    try {
      onAdd(await exportDrawing(editor.current));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not export the drawing.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-testid="drawing-dialog"
        aria-describedby={undefined}
        className="w-[min(960px,94vw)] max-w-none gap-0 p-0"
      >
        <div className="relative z-10 flex items-center justify-between gap-3 border-b bg-background px-4 py-3">
          <div>
            <DialogTitle className="text-sm font-semibold">Draw</DialogTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Sketch an idea and attach it to this card.
            </p>
          </div>
          <div className="flex shrink-0 gap-1">
            <Button data-testid="drawing-undo" size="sm" variant="ghost" onClick={() => editor.current?.undo()}>
              Undo
            </Button>
            <Button data-testid="drawing-redo" size="sm" variant="ghost" onClick={() => editor.current?.redo()}>
              Redo
            </Button>
            <Button
              data-testid="drawing-copy"
              size="sm"
              variant="ghost"
              disabled={!hasSelection}
              onClick={copy}
            >
              Copy
            </Button>
          </div>
        </div>

        <div data-testid="drawing-canvas" className="relative isolate h-[60vh] min-h-80 w-full overflow-hidden">
          <Tldraw
            licenseKey={LICENSE_KEY}
            components={COMPONENTS}
            overrides={OVERRIDES}
            options={OPTIONS}
            onMount={(next) => {
              editor.current = next;
              next.setCurrentTool("draw");
              next.setCameraOptions({ zoomSteps: [1], wheelBehavior: "none" });
              const updateSelection = () =>
                setHasSelection(next.getSelectedShapeIds().length > 0);
              const unlisten = next.store.listen(updateSelection, { scope: "session" });
              updateSelection();
              return () => {
                unlisten();
                editor.current = null;
                // tldraw keeps UI preferences by default; this sketch is disposable.
                window.localStorage.removeItem("TLDRAW_USER_DATA_v3");
              };
            }}
          />
        </div>

        <div className="relative z-10 flex items-center justify-between gap-3 border-t bg-background px-4 py-3">
          <span data-testid="drawing-error" role="alert" className="min-w-0 truncate text-xs text-destructive">
            {error}
          </span>
          <div className="flex shrink-0 gap-2">
            <Button data-testid="drawing-cancel" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button data-testid="drawing-add" size="sm" disabled={busy} onClick={() => void add()}>
              {busy ? "Adding…" : "Add drawing"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
