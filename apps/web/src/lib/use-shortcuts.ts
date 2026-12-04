import { useEffect, useEffectEvent } from "react";

export type GlobalShortcuts = {
  palette: () => void;
  help: () => void;
  escape: () => void;
};

const TEXT_ENTRY_TAGS = ["INPUT", "TEXTAREA", "SELECT"];

const isTypingTarget = (eventTarget: EventTarget | null) =>
  eventTarget instanceof HTMLElement &&
  (TEXT_ENTRY_TAGS.includes(eventTarget.tagName) || eventTarget.isContentEditable);

// Global keys. Escape wins everywhere; bare letters stay out of text fields.
export function useShortcuts(globalShortcuts: GlobalShortcuts) {
  const handleShortcutKey = useEffectEvent((keyEvent: KeyboardEvent) => {
    if ((keyEvent.metaKey || keyEvent.ctrlKey) && keyEvent.key.toLowerCase() === "k") {
      keyEvent.preventDefault();
      globalShortcuts.palette();
      return;
    }
    if (keyEvent.key === "Escape") {
      globalShortcuts.escape();
      return;
    }
    if (isTypingTarget(keyEvent.target)) return;
    // Bare letters only: Cmd+T, Ctrl+T etc. belong to the browser.
    if (keyEvent.metaKey || keyEvent.ctrlKey || keyEvent.altKey) return;
    if (keyEvent.key === "?") {
      keyEvent.preventDefault();
      globalShortcuts.help();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", handleShortcutKey);
    return () => window.removeEventListener("keydown", handleShortcutKey);
  }, []);
}
