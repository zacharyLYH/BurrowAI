# Edge routing — parent bottom to child top

## Goal

Make a branch's parentage obvious. Today every descendant stays on the parent's row, and edges (source left → target right) render behind the cards, so a parent's long edge to its newest child is hidden behind the intermediate siblings — only the last segment shows, making the arrow look like it comes from the previous sibling. The data is already correct (`source: parentId`); this is a routing/visibility fix only.

## Change (handles only, layout unchanged)

- `node-card.tsx`: change the target handle from `Position.Left` to `Position.Top`, and the source handle from `Position.Right` to `Position.Bottom`. Keep `isConnectable={false}` and `HANDLE_STYLE`. Give them stable ids (`in` / `out`).
- `canvas.tsx`: on each edge set `sourceHandle: "out"`, `targetHandle: "in"`. Keep `type: "smoothstep"` and the existing stroke/marker.
- No change to `nextPosition` or any layout/position logic. Children still extend to the right on the parent's row.

## Why this fixes it

A smoothstep from a parent's **bottom** to a child's **top** leaves downward, runs along a lane **below** the row, then rises into the child. Because edges render behind nodes, the segment now passes *under* the intermediate siblings instead of *through* them, so the whole run from parent to child stays visible and clearly originates at the parent's bottom edge. The root's edge to its newest child is the one that was misread; it now reads as root → child.

## Layout impact

- Horizontal row layout is untouched; card positions and the camera are unchanged.
- Cards keep their existing handles' visual style; only the side they sit on changes (top/bottom instead of left/right).
- The root keeps a bottom source handle (for its children); its top target handle is unused but harmless. Keep both for uniformity.

## Assets and baselines to regenerate

This changes every edge, so all visual baselines and recordings must be redone after the code change:

- `npx playwright test -u` to refresh `tests/*-snapshots/*.png` (edges appear in most canvas shots).
- `WALKTHROUGH=1 npx playwright test tests/walkthrough.spec.ts tests/guide.spec.ts` to re-record the walkthrough and the five tour clips (and their posters).
- Review the refreshed baselines for the new bottom→top routing before committing.

## Invariants

- Edge data is unchanged: `source = parentId`, `target = child.id`.
- Layout/positions are unchanged; only handle sides and edge endpoints move.
- Parentage is readable at a glance: an edge visibly leaves the parent's bottom and enters the child's top.
- No schema, API, or persistence change.

## Exit

A follow-up on any card shows an arrow that clearly runs from the parent's bottom, under any siblings, into the child's top; all screenshots and videos are regenerated to match, and the e2e suite is green.