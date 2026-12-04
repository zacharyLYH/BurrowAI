import { useState } from "react";

// One owner for a composer's staged files and whether the picker is on top.
// The optional callback lets a composer react to the picker closing, e.g. to
// restore focus or keep a blur guard quiet.
export function useAttachments(onPickerClose?: () => void) {
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [isPickerOpen, setIsPickerOpen] = useState(false);

  return {
    files: stagedFiles,
    isPickerOpen,
    submitFiles: stagedFiles.length ? stagedFiles : undefined,
    picker: {
      files: stagedFiles,
      onChange: setStagedFiles,
      onDialogOpenChange: (isOpen: boolean) => {
        setIsPickerOpen(isOpen);
        if (!isOpen) onPickerClose?.();
      },
    },
    clear: () => setStagedFiles([]),
  };
}
