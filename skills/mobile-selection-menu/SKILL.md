---
name: mobile-selection-menu
description: The OS text-selection menu on iOS Safari and Android Chrome cannot be hidden by CSS or JS, and it swallows taps on anything drawn in the band beside the selection. Park custom selection actions elsewhere.
---

# Custom selection toolbars vs the native selection menu

## The sharp edge

Long-press text on a phone and the OS draws its own menu (Copy / Look Up / Share on iOS,
Copy / Share / Select all on Android) in a **native layer above the page**, next to the
selection: above it by default, below it when there is no room above.

Consequences for a custom "Ask about this"-style action:

- The native layer is not DOM. Nothing you render in that band is visible or tappable
  there, no matter the `z-index`.
- The menu also eats the tap that dismisses it in some iOS versions, so the first tap on
  an action sitting underneath may do nothing. Keep the action mounted after a miss
  (do not clear it on selection collapse) so a second tap lands.
- There is **no** way to remove the menu while keeping text selectable:
  - `-webkit-touch-callout: none` only disables the *link* callout (MDN), not the
    text-selection edit menu.
  - `user-select: none` kills selection entirely.
  - Android's floating toolbar has no CSS opt-out at all.

## The workaround

Do not fight it. Give the action a spot the menu never reaches:

- **Below the selection, on every screen.** The menu owns the band above it, so a
  pill underneath can never be covered or take a swallowed tap. No device branch.
- Fall back to the **side** of the selection (right, then left) when the pill would
  go off the bottom edge — or when there is no room above the selection, because
  that is exactly when the OS flips its menu down into the below slot.
- Keep the pill's top edge `gap` under `rect.bottom` and centered on the selection,
  clamped by the safe-area gutters. Both placement and rendering read the same
  `PILL_SIZE`, so they cannot drift.

Placing the action *above* the selection is the original bug: that band belongs to
the native layer, no matter the `z-index`.

## Testing

`pointer: coarse` matches Playwright's `devices["iPhone 13"]` (it sets `hasTouch`), so the
mobile project exercises the touch branch with no extra config. Assert the pill's box is
inside the viewport and tap it; do not assert an absolute position.
