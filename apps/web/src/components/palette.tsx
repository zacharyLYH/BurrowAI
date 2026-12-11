import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import type { Node as BurrowNode } from "@burrowai/types";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

type PaletteCommand = { label: string; run: () => void };

type Props = {
  open: boolean;
  nodes: BurrowNode[];
  commands: PaletteCommand[];
  onJump: (cardId: string) => void;
  onClose: () => void;
};

type CardMatch = { cardId: string; cardTitle: string; matchedField: string };

// Everything the card displays is searchable, including a preset-only origin.
function searchCards(cards: BurrowNode[], searchQuery: string): CardMatch[] {
  const lowercaseQuery = searchQuery.trim().toLowerCase();
  if (!lowercaseQuery) return [];
  const matches: CardMatch[] = [];
  for (const card of cards) {
    const searchableFields: [string, string | undefined][] = [
      ["title", card.title],
      ["question", card.origin.question],
      ["preset", card.origin.preset?.label],
      ["passage", card.origin.selectedText],
      ["body", card.markdown],
    ];
    const matchedField = searchableFields.find(([, fieldValue]) =>
      fieldValue?.toLowerCase().includes(lowercaseQuery),
    );
    if (matchedField) {
      matches.push({
        cardId: card.id,
        cardTitle: card.title || "Untitled",
        matchedField: matchedField[0],
      });
    }
  }
  return matches.slice(0, 8);
}

export function Palette({ open, nodes: cards, commands: paletteCommands, onJump, onClose }: Props) {
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const matches = useMemo(() => searchCards(cards, searchQuery), [cards, searchQuery]);
  const visibleRows: PaletteCommand[] = searchQuery.trim()
    ? matches.map((match) => ({
        label: `${match.cardTitle} · ${match.matchedField}`,
        run: () => onJump(match.cardId),
      }))
    : paletteCommands;

  useEffect(() => {
    if (!open) return;
    setSearchQuery("");
    setHighlightedIndex(0);
  }, [open]);

  const runVisibleRow = (rowIndex: number) => {
    const chosenRow = visibleRows[rowIndex];
    if (!chosenRow) return;
    onClose();
    chosenRow.run();
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent
        data-testid="palette"
        aria-label="Command palette"
        className="overflow-visible border-0 bg-transparent p-0 shadow-none"
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: "spring", stiffness: 400, damping: 30 }}
          className="overflow-hidden rounded-xl border bg-card shadow-xl"
        >
          <DialogTitle className="sr-only">Command palette</DialogTitle>
          <input
            autoFocus
            data-testid="palette-input"
            value={searchQuery}
            placeholder="Search cards or type a command"
            aria-label="Search cards"
            className="db-palette-input"
            onChange={(changeEvent) => {
              setSearchQuery(changeEvent.target.value);
              setHighlightedIndex(0);
            }}
            onKeyDown={(keyEvent) => {
              if (keyEvent.key === "ArrowDown") {
                keyEvent.preventDefault();
                setHighlightedIndex((currentIndex) =>
                  Math.min(visibleRows.length - 1, currentIndex + 1),
                );
              }
              if (keyEvent.key === "ArrowUp") {
                keyEvent.preventDefault();
                setHighlightedIndex((currentIndex) => Math.max(0, currentIndex - 1));
              }
              if (keyEvent.key === "Enter") {
                keyEvent.preventDefault();
                runVisibleRow(highlightedIndex);
              }
            }}
          />
          <ul className="db-palette-list" role="listbox" aria-label="Results">
            {visibleRows.map((paletteRow, rowIndex) => (
              <li
                key={`${paletteRow.label}-${rowIndex}`}
                role="option"
                aria-selected={rowIndex === highlightedIndex}
              >
                <button
                  type="button"
                  data-testid={`palette-row-${rowIndex}`}
                  className={rowIndex === highlightedIndex ? "db-palette-row active" : "db-palette-row"}
                  onMouseEnter={() => setHighlightedIndex(rowIndex)}
                  onClick={() => runVisibleRow(rowIndex)}
                >
                  {paletteRow.label}
                </button>
              </li>
            ))}
            {visibleRows.length === 0 && <li className="db-palette-empty">No matches</li>}
          </ul>
        </motion.div>
      </DialogContent>
    </Dialog>
  );
}
