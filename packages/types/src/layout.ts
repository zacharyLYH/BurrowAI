import type { Coords, Node as BurrowNode } from "./types.ts";

// Card geometry is shared: the web canvas, server placement and fixtures must
// agree on the same row step.
export const CARD_WIDTH = 320;
export const CARD_GAP = 24;
export const CARD_HEIGHT = 240;
export const NODE_STEP = CARD_WIDTH + CARD_GAP;
// New children sit a little below their parent's row, so a borrow reads as
// bottom-right of its parent; further siblings stack below the first child.
export const CHILD_ROW_OFFSET = 48;

const cardWidth = (card: BurrowNode) => card.size?.width ?? CARD_WIDTH;
const cardHeight = (card: BurrowNode) => card.size?.height ?? CARD_HEIGHT;

const overlapsHorizontally = (card: BurrowNode, x: number) =>
  card.position.x < x + CARD_WIDTH && card.position.x + cardWidth(card) > x;

const overlapsVertically = (card: BurrowNode, y: number) =>
  card.position.y < y + CARD_HEIGHT && card.position.y + cardHeight(card) > y;

// Drop the proposed card to the nearest free vertical slot in its column.
// Cards are sorted top-down so each obstruction pushes the slot below it.
const belowOccupiedSlot = (cards: BurrowNode[], x: number, y: number): number => {
  let clearedY = y;
  for (const card of [...cards].sort((a, b) => a.position.y - b.position.y)) {
    if (overlapsHorizontally(card, x) && overlapsVertically(card, clearedY)) {
      clearedY = card.position.y + cardHeight(card) + CARD_GAP;
    }
  }
  return clearedY;
};

// The first child sits below-right of its parent. Any further child stacks
// directly under the bottom-most sibling, so a parent's children form a column.
// `cards` is the burrow before the new card is inserted.
export function nextChildPosition(cards: BurrowNode[], parentCard: BurrowNode): Coords {
  const children = cards.filter((card) => card.parentId === parentCard.id);
  const bottomChild = children.reduce<BurrowNode | null>((lowestChild, child) => {
    if (!lowestChild) return child;
    const childBottom = child.position.y + cardHeight(child);
    const lowestBottom = lowestChild.position.y + cardHeight(lowestChild);
    return childBottom > lowestBottom ||
      (childBottom === lowestBottom && child.position.x > lowestChild.position.x)
      ? child
      : lowestChild;
  }, null);
  const x = bottomChild ? bottomChild.position.x : parentCard.position.x + NODE_STEP;
  const y = bottomChild
    ? bottomChild.position.y + cardHeight(bottomChild) + CARD_GAP
    : parentCard.position.y + CHILD_ROW_OFFSET;
  return { x, y: belowOccupiedSlot(cards, x, y) };
}
