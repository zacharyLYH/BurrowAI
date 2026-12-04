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

const MAX_DRAWING_DIMENSION = 2048;
const JPEG_QUALITY = 0.9;
const EXPORT_PADDING = 24;

// One page, no navigation chrome, and only the tools a sketch needs.
const SKETCH_TOOL_IDS = [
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
const SketchToolbar = () => <DefaultToolbar maxItems={SKETCH_TOOL_IDS.length} />;

const TLDRAW_COMPONENTS: TLComponents = {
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
  Toolbar: SketchToolbar,
  UserPresenceEditor: null,
  ZoomMenu: null,
};
const TLDRAW_OVERRIDES: TLUiOverrides = {
  tools: (_editor, tools) => {
    const keptTools: typeof tools = {};
    for (const toolId of SKETCH_TOOL_IDS) {
      if (tools[toolId]) keptTools[toolId] = tools[toolId];
    }
    return keptTools;
  },
};
const TLDRAW_OPTIONS = { maxPages: 1 };
// A tldraw license key removes the watermark; without one, tldraw keeps it.
const TLDRAW_LICENSE_KEY = import.meta.env.VITE_TLDRAW_LICENSE_KEY;

const renderDrawingFile = async (editor: Editor): Promise<File> => {
  const pageShapeIds = [...editor.getCurrentPageShapeIds()];
  if (pageShapeIds.length === 0) throw new Error("Draw something first.");

  const contentBounds = editor.getCurrentPageBounds();
  const widestSide =
    Math.max(contentBounds?.width ?? 0, contentBounds?.height ?? 0) + EXPORT_PADDING * 2;
  const exportScale =
    widestSide > MAX_DRAWING_DIMENSION ? MAX_DRAWING_DIMENSION / widestSide : 1;
  const { blob: renderedBlob } = await editor.toImage(pageShapeIds, {
    format: "jpeg",
    background: true,
    darkMode: false,
    padding: EXPORT_PADDING,
    pixelRatio: 1,
    quality: JPEG_QUALITY,
    scale: exportScale,
  });
  if (renderedBlob.size > MAX_ASSET_BYTES) throw new Error("The drawing is too large.");
  const exportedAt = Date.now();
  return new File([renderedBlob], `drawing-${exportedAt}.jpg`, {
    type: "image/jpeg",
    lastModified: exportedAt,
  });
};

type DrawingDialogProps = {
  onAdd: (file: File) => void;
  onClose: () => void;
};

export default function DrawingDialog({ onAdd, onClose }: DrawingDialogProps) {
  const editorRef = useRef<Editor | null>(null);
  const [exportError, setExportError] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [hasSelectedShapes, setHasSelectedShapes] = useState(false);

  const duplicateSelection = () => {
    const activeEditor = editorRef.current;
    if (!activeEditor) return;
    const selectedShapeIds = activeEditor.getSelectedShapeIds();
    if (selectedShapeIds.length === 0) return;
    activeEditor.duplicateShapes(selectedShapeIds, { x: 24, y: 24 });
    activeEditor.setCurrentTool("select");
  };

  const addDrawing = async () => {
    if (!editorRef.current || isExporting) return;
    setIsExporting(true);
    setExportError("");
    try {
      onAdd(await renderDrawingFile(editorRef.current));
      onClose();
    } catch (exportCause) {
      setExportError(
        exportCause instanceof Error ? exportCause.message : "Could not export the drawing.",
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(nextOpen) => !nextOpen && onClose()}>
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
            <Button
              data-testid="drawing-undo"
              size="sm"
              variant="ghost"
              onClick={() => editorRef.current?.undo()}
            >
              Undo
            </Button>
            <Button
              data-testid="drawing-redo"
              size="sm"
              variant="ghost"
              onClick={() => editorRef.current?.redo()}
            >
              Redo
            </Button>
            <Button
              data-testid="drawing-copy"
              size="sm"
              variant="ghost"
              disabled={!hasSelectedShapes}
              onClick={duplicateSelection}
            >
              Copy
            </Button>
          </div>
        </div>

        <div data-testid="drawing-canvas" className="relative isolate h-[60vh] min-h-80 w-full overflow-hidden">
          <Tldraw
            licenseKey={TLDRAW_LICENSE_KEY}
            components={TLDRAW_COMPONENTS}
            overrides={TLDRAW_OVERRIDES}
            options={TLDRAW_OPTIONS}
            onMount={(mountedEditor) => {
              editorRef.current = mountedEditor;
              mountedEditor.setCurrentTool("draw");
              mountedEditor.setCameraOptions({ zoomSteps: [1], wheelBehavior: "none" });
              const syncSelection = () =>
                setHasSelectedShapes(mountedEditor.getSelectedShapeIds().length > 0);
              const stopListening = mountedEditor.store.listen(syncSelection, {
                scope: "session",
              });
              syncSelection();
              return () => {
                stopListening();
                editorRef.current = null;
                // tldraw keeps UI preferences by default; this sketch is disposable.
                window.localStorage.removeItem("TLDRAW_USER_DATA_v3");
              };
            }}
          />
        </div>

        <div className="relative z-10 flex items-center justify-between gap-3 border-t bg-background px-4 py-3">
          <span data-testid="drawing-error" role="alert" className="min-w-0 truncate text-xs text-destructive">
            {exportError}
          </span>
          <div className="flex shrink-0 gap-2">
            <Button data-testid="drawing-cancel" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="drawing-add"
              size="sm"
              disabled={isExporting}
              onClick={() => void addDrawing()}
            >
              {isExporting ? "Adding…" : "Add drawing"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
