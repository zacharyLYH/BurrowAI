import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { MAX_ASSET_BYTES, MAX_UPLOAD_FILES } from "@burrowai/types";
import { create, type FilePondFile, type FilePondOptions } from "filepond";
import "filepond/dist/filepond.min.css";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const MEGABYTES = Math.round(MAX_ASSET_BYTES / 1024 / 1024);

// The canvas and its styles load only when someone opens the drawing modal.
const DrawingDialog = lazy(() => import("@/components/drawing-dialog"));

const toFiles = ({ file }: FilePondFile): File[] =>
  file
    ? [new File([file], file.name, { type: file.type, lastModified: file.lastModified })]
    : [];

function Pencil({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path d="m15 5 4 4M4 20l4-1 10-10a2.8 2.8 0 0 0-4-4L4 15l-1 4Z" />
    </svg>
  );
}

function Paperclip({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden
      className={className}
    >
      <path d="M21.4 11.05 12.25 20.2a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 1 1 5.66 5.66l-9.2 9.19a2 2 0 1 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

// FilePond is uncontrolled: it seeds from the stored selection when the dialog
// mounts, then reports every add or remove. The React adapter leaves a destroyed
// instance behind when StrictMode double-mounts, so mount the core directly with
// symmetric setup and teardown, and pin the seed for the mount.
function Uploader({
  initial,
  onChange,
}: {
  initial: File[];
  onChange: (files: File[]) => void;
}) {
  const filePondHost = useRef<HTMLDivElement>(null);
  // FilePond calls back from outside React; an Effect Event sees the latest prop.
  const reportFiles = useEffectEvent(onChange);
  const seedFiles = useRef(initial);

  useEffect(() => {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    filePondHost.current?.replaceChildren(fileInput);
    const filePondOptions: FilePondOptions = {
      files: seedFiles.current,
      allowMultiple: true,
      maxFiles: MAX_UPLOAD_FILES,
      maxFileSize: MAX_ASSET_BYTES,
      acceptedFileTypes: ["image/*", "application/pdf"],
      credits: false,
      instantUpload: false,
      labelIdle: 'Drop images or PDFs here, or <span class="filepond--label-action">browse</span>',
      onupdatefiles: (pondFiles) => reportFiles(pondFiles.flatMap(toFiles)),
    };
    const filePond = create(fileInput, filePondOptions);
    return () => {
      void filePond.destroy();
    };
  }, []);

  return <div ref={filePondHost} />;
}

type AttachmentPickerProps = {
  // One scope per composer keeps test ids unique on the page.
  scope: string;
  files: File[];
  onChange: (files: File[]) => void;
  // Lets a parent dialog keep itself open while the picker is on top.
  onDialogOpenChange?: (open: boolean) => void;
  className?: string;
};

// The one attach entry point: chips and the picker dialog, shared by the new
// burrow composer and the follow-up drawer.
export function AttachmentPicker({
  scope,
  files,
  onChange,
  onDialogOpenChange,
  className,
}: AttachmentPickerProps) {
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isDrawingOpen, setIsDrawingOpen] = useState(false);

  const setPickerOpen = (isOpen: boolean) => {
    setIsPickerOpen(isOpen);
    onDialogOpenChange?.(isOpen);
  };

  const setDrawingOpen = (isOpen: boolean) => {
    setIsDrawingOpen(isOpen);
    onDialogOpenChange?.(isOpen);
  };

  return (
    <>
      <div
        data-testid={`attach-bar-${scope}`}
        className={cn("flex flex-nowrap items-center gap-1 overflow-x-auto", className)}
      >
        <Button
          type="button"
          data-testid={`attach-${scope}`}
          size="xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground"
          onClick={() => setPickerOpen(true)}
        >
          <Paperclip className="size-3.5" />
          Attach
        </Button>
        <Button
          type="button"
          data-testid={`draw-${scope}`}
          size="xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground"
          disabled={files.length >= MAX_UPLOAD_FILES}
          onClick={() => setDrawingOpen(true)}
        >
          <Pencil className="size-3.5" />
          Draw
        </Button>
        {files.map((attachedFile, fileIndex) => (
          <button
            key={`${attachedFile.name}-${fileIndex}`}
            type="button"
            data-testid={`attach-file-${scope}-${fileIndex}`}
            title={`Remove ${attachedFile.name}`}
            onClick={() =>
              onChange(files.filter((_, currentIndex) => currentIndex !== fileIndex))
            }
            className="flex max-w-40 shrink-0 items-center gap-1 truncate rounded-full border bg-muted/50 py-0.5 pr-2 pl-2.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <span className="truncate">{attachedFile.name}</span>
            <span aria-hidden className="text-[13px] leading-none">
              ×
            </span>
          </button>
        ))}
      </div>

      {isDrawingOpen && (
        <Suspense
          fallback={
            <div
              data-testid="drawing-loading"
              className="fixed inset-0 z-50 grid place-items-center bg-background/80 text-sm text-muted-foreground"
            >
              Loading canvas…
            </div>
          }
        >
          <DrawingDialog
            onAdd={(drawnFile) => onChange([...files, drawnFile].slice(0, MAX_UPLOAD_FILES))}
            onClose={() => setDrawingOpen(false)}
          />
        </Suspense>
      )}

      <Dialog open={isPickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent
          data-testid={`attach-dialog-${scope}`}
          aria-describedby={undefined}
          className="top-[10vh] w-[460px] p-0"
        >
          <div className="flex items-center gap-3 border-b px-5 py-4">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Paperclip className="size-4" />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-sm font-semibold">Attach images or PDFs</DialogTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Verified and saved with this card when you ask.
              </p>
            </div>
          </div>

          <div className="db-attach px-5 py-4">
            <Uploader initial={files} onChange={onChange} />
          </div>

          <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
            <span
              data-testid={`attach-count-${scope}`}
              className="text-xs text-muted-foreground"
            >
              {files.length
                ? `${files.length} of ${MAX_UPLOAD_FILES} attached`
                : `Up to ${MAX_UPLOAD_FILES} files · ${MEGABYTES} MB each`}
            </span>
            <Button
              data-testid={`attach-done-${scope}`}
              size="sm"
              onClick={() => setPickerOpen(false)}
            >
              Done
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
