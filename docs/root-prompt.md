# Root prompt — orientation and a direction menu

## Goal

Make the first node of a burrow behave differently from every other node. A follow-up is a drill: narrow, deepen, stay anchored. The root is orientation: the user is at the mouth of the burrow deciding which way to dig. The root answer should map the territory and hand back a menu of directions, not front-load depth the user has not asked for.

## Where the root is known

- The root is the only node with `parentId === null`; `runs.ts` sets `isRoot` in the prompt context.
- `buildAnswerRequest` is the single live generator path; the critic receives the ask and the body, never the transcript.
- Do not infer root from empty history: a node can be deep and still have no answer yet.

## Prompt shape

Append `CARD_MODE_ROOT_PROMPT` to the system prompt when `isRoot` is true, and append `CARD_MODE_CHILD_PROMPT` otherwise. The card mode is the last block in the system message: it carries the root orientation, this card's word limit, and the send check. Never edit `system.md` globally; the shared prompt keeps serving every card.

The root mode:

> This is the root card. It sets the trunk of the map. Give the one idea the topic rests on, add just enough orientation to see the shape ahead, and stop. It may go past 300 words, but only to set the trunk; never tour every branch.

The root turn keeps the same free-form body contract. The critic owns the structured title and follow-ups.

## What comes back

- **title** — unchanged.
- **followups** — at the root, 3–5 questions (not 2–3), each a distinct facet. This is the navigation menu; two or three is too thin to choose from, and three rephrasings of one sub-topic are a failure.
- **body** — a map: the core idea first, then 2–4 named sub-areas. Deliberately not exhaustive.

## Contract and validator changes

- The critic response schema makes the follow-up count root-aware: 2–3 for drills, 3–5 for the root. `isRoot` comes from the same prompt context.
- `node-card.tsx` renders an arbitrary-length chip list, so 3–5 chips need no UI change.

## Deferred

- **`START:` field** — a single recommended first branch, rendered as a distinct chip. Highest-leverage add for choice paralysis, but a new header key plus chip treatment. Ship only if root sessions show users stalling at the menu.

## Invariants

- The root is the only turn that gets `CARD_MODE_ROOT_PROMPT`; every other turn gets `CARD_MODE_CHILD_PROMPT`.
- The root still returns a non-empty body; the static checks and the critic, not the directive, are the gate.
- The menu is divergent: branches span distinct facets and each names its subject.
- The follow-up count is conditional in the response schema; the record shape is unchanged.

## Exit

A new burrow opens on a root card whose answer reads as a map of the topic and whose 3–5 follow-up chips offer genuinely different directions to branch into, while every drill and passage prompt behaves exactly as it does today.