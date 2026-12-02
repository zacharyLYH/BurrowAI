# Root prompt — orientation and a direction menu

## Goal

Make the first node of a burrow behave differently from every other node. A follow-up is a drill: narrow, deepen, stay anchored. The root is orientation: the user is at the mouth of the burrow deciding which way to dig. The root answer should map the territory and hand back a menu of directions, not front-load depth the user has not asked for.

## Where the root is known

- The root is the only node with `parentId === null`; `runs.ts` sets `isRoot` in the prompt context.
- `buildRequest` is the single live prompt path; graph passes the same context for answer, repair and validation.
- Do not infer root from empty history: a node can be deep and still have no answer yet.

## Prompt shape

Append a conditional `ROOT_DIRECTIVE` to the system prompt when `isRoot` is true, gated exactly like `PASSAGE_DIRECTIVE` in `prompt.ts`. Never edit `system.md` globally; the shared prompt must keep serving drills unchanged.

`ROOT_DIRECTIVE`:

> This is the opening question of a burrow. The user wants to explore this topic, not receive a single final answer. Give a concise map of the territory: lead with the one core idea or answer, then lay out the main sub-areas, perspectives, or branches in short skimmable sections. Favor breadth and clear branching over exhaustive depth — depth is what follow-ups are for. The follow-ups are the user's menu of directions: make them genuinely divergent (for example foundational, applied, historical, debated, adjacent) and each a standalone question that names its subject.

The root turn keeps the `TITLE / FOLLOWUPS / body` contract. Only the parameters change.

## What comes back

- **TITLE** — unchanged.
- **FOLLOWUPS** — at the root, 3–5 questions (not 2–3), each a distinct facet. This is the navigation menu; two or three is too thin to choose from, and three rephrasings of one sub-topic are a failure.
- **body** — a map: the core idea first, then 2–4 named sub-areas. Deliberately not exhaustive.

## Contract and validator changes

- `validate.ts` makes the count root-aware: 2–3 for drills, 3–5 for the root. `isRoot` comes from the same prompt context.
- `header.ts` parsing is unchanged; it already accepts any list length.
- `node-card.tsx:393` renders an arbitrary-length chip list, so 3–5 chips need no UI change.

## Deferred

- **`START:` field** — a single recommended first branch, rendered as a distinct chip. Highest-leverage add for choice paralysis, but a new header key plus chip treatment. Ship only if root sessions show users stalling at the menu.

## Invariants

- The root is the only turn that gets `ROOT_DIRECTIVE`; drills and passages are untouched.
- The root still returns a valid header and a non-empty body; the validator, not the directive, is the gate.
- The menu is divergent: branches span distinct facets and each names its subject.
- No schema change is required for the core shape; only the validator's follow-up count becomes conditional.

## Exit

A new burrow opens on a root card whose answer reads as a map of the topic and whose 3–5 follow-up chips offer genuinely different directions to branch into, while every drill and passage prompt behaves exactly as it does today.