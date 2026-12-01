import { useState } from "react";

// One owner for a composer's staged files and whether the picker is on top.
// The optional callback lets a composer react to the picker closing, e.g. to
// restore focus or keep a blur guard quiet.
export function useAttachments(onDialogClose?: () => void) {
  const [files, setFiles] = useState<File[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);

  return {
    files,
    dialogOpen,
    submitFiles: files.length ? files : undefined,
    picker: {
      files,
      onChange: setFiles,
      onDialogOpenChange: (open: boolean) => {
        setDialogOpen(open);
        if (!open) onDialogClose?.();
      },
    },
    clear: () => setFiles([]),
  };
}
