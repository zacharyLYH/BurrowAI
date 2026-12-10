# Mobile and drawing fixes

Spec only. No code yet. Order: 1, 3, 6, 7 first, then 4 and 5.

## 1. Toolbar under the Dynamic Island

**Issue:** `index.html` viewport lacks `viewport-fit=cover`, so `env(safe-area-inset-top)` is `0` in the standalone PWA. The mobile toolbar then relies on a hardcoded `52px` floor, which is less than the ~59px island/status area, so it renders underneath the island.

**Change:** add `viewport-fit=cover`; define one safe-area token and set mobile toolbar top to that token plus an 8px gap; remove the 52px floor; add side safe-area padding for landscape.

**Accept:** on a 390×844 standalone screen with a 59px top inset, toolbar clears the island.

## 2. Landing phone frame

**Issue:** the landing phone frame shows a fake pill and empty top strip, so the toolbar looks correctly placed and the user cannot judge real iPhone fit.

**Change:** render a realistic iPhone shell: status bar, Dynamic Island, home indicator, screen radius. Keep the 390×844 walkthrough video, overlay real chrome, and re-record the mobile walkthrough plus poster after fix 1.

**Accept:** island visibly overlays app content and the toolbar sits below it.

## 3. Push prompt shifts the toolbar

**Issue:** push/toast/offline overlays live inside the workspace layer, and toolbar offset mixes safe-area with hardcoded spacing. A notification permission prompt or status-bar change can shift what the user sees.

**Change:** portal overlays to `document.body` as fixed layers; toolbar reads only the safe-area token. Push prompt respects the bottom safe area and never overlaps the toolbar.

**Accept:** toolbar bounding box is identical with and without the push prompt or a toast.

## 4. Follow-up input hidden by keyboard

**Issue:** the drawer focuses with `preventScroll: true`, while the workspace is `h-dvh overflow-hidden` with React Flow transforms. Nothing scrolls, so a low card leaves the textarea under the keyboard.

**Change:** on open, compare the textarea against `visualViewport` and nudge the React Flow camera so the input stays at least 12px above the keyboard. Re-run on keyboard resize, orientation change, and panel growth. Cap the drawer height and let it scroll when space is tight. Do not fight an explicit user pan.

**Accept:** at 390×844 with a 336px keyboard, the focused textarea is fully visible.

## 5. Selection is a two-step flow on desktop and mobile

**Issue:** `use-passage.ts` commits 200ms after any `selectionchange`. On touch, the popover and backdrop appear while the user is still dragging native handles. Desktop also jumps straight from selection to popover, so both platforms skip the confirm step.

**Change:** both platforms show a non-blocking “Ask about this” pill after selection settles, always below the selection, centered and clamped to the viewport. Below is the one band the OS selection menu never takes: it owns the band above the selection, and only flips below when it has no room above. The pill moves beside the selection (right, then left) when below would clip the bottom edge or when the menu is about to flip down. It must not steal selection gestures or appear mid-drag. Dismiss on selection collapse, canvas pan, scroll, tap-away, or after asking. Mouse drag and double-click still commit on release, but now to the pill rather than the popover.

**Test:** real Playwright mobile usability test, not a faked or state-injected one. Run the touch-enabled iPhone 13 project (390-wide; 844px screen, 664px Safari viewport). Create the long-press through Chromium CDP `Input.synthesizeTapGesture` with `duration: 900`, `tapCount: 1`, `gestureSourceType: "touch"`; this lands the real OS gesture and native word selection, not `createRange` or a mocked hook. Assert the browser selection is non-empty, only the Ask pill appears (no popover), tapping the pill opens the passage modal, and the canvas can still pan afterward. Update every existing selection test to click/tap the pill before expecting the popover.

**Accept:** desktop and mobile both require the extra step; mobile handles are not interrupted; the updated drag-on-release test passes on both.

## 6. tldraw icons and fonts blank

**Issue:** tldraw v5.6.2 loads icons, fonts, and the watermark from `https://cdn.tldraw.com/<version>/…`. Production nginx CSP restricts `img-src`, `font-src`, and `connect-src` to self, so assets are blocked. Dev and snapshot tests have no CSP, which is why they pass.

**Change:** allow `https://cdn.tldraw.com` in `img-src`, `font-src`, and `connect-src` in `deploy/nginx.conf`. Keep the production watermark; that is licensing behavior, not a bug.

**Accept:** drawing UI renders icons and fonts under production CSP. No change to drawing behavior or snapshots.

## 7. Toolbar gap between Fit and Export

**Issue:** `toolbar.tsx` renders two sibling toolbar pills with a 6px gap, creating dead space between Fit and Export.

**Change:** merge into one continuous pill and use a separator before Export for grouping. Apply at both breakpoints; keep horizontal scrolling at 390px.

**Accept:** one continuous pill with no dead gap on desktop or mobile; the mobile toolbar still scrolls and passes its snapshot.

## 8. Toolbar escapes the viewport after follow-up input

**Issue:** the follow-up textarea renders at `14px`, below iOS Safari's 16px
auto-zoom threshold. Focusing it zooms and pans the visual viewport. The
signed-in app also left the document scrollable, so a keyboard pan dragged the
absolutely positioned toolbar into the Dynamic Island and moved the Ask
follow-up handle away from the user's tap.

**Change:** lock `html`/`body` to the document while the signed-in app is
mounted (no document scroll or overscroll); make the app shell follow the
visual viewport (top, left, width, height) so iOS keyboard pans and zooms cannot
move the visible region out from under the chrome; keep the toolbar absolute
inside that shell; floor every touch form control at 16px so iOS never
auto-zooms it.

**Accept:** neither a simulated document pan nor a simulated visual viewport
pan can move the toolbar out of the visible region; opening a suggested
follow-up, selecting all, deleting, and dismissing leaves the toolbar box
unchanged and the Ask follow-up handle tappable.

## 9. Bare strip below the canvas on mobile

**Issue:** the app shell follows the visible viewport, but `SidebarInset` and
`SidebarProvider` still used `h-svh`/`min-h-svh` from the sidebar template. When
Safari's URL bar collapses, the visible viewport grows past `svh`; the canvas
stopped at the small height and left a strip of page background below it.

**Change:** inside the shell every layout surface uses `h-full min-h-0`, not a
viewport unit. Only the shell itself reads the visual viewport.

**Accept:** with the visible viewport taller than the browser's small viewport,
the canvas bottom equals the shell bottom.

## Pinned tests

Every fix ships with a test that locks the behavior. No fix is complete without one.

- 1: mobile toolbar test overrides the safe-area token and asserts the toolbar clears it; a visible push prompt or toast does not move it.
- 2: landing frame test asserts status bar, Dynamic Island, home indicator, and contained mobile video.
- 3: toggle the push prompt and assert the toolbar bounding box is unchanged.
- 4: follow-up drawer with a reduced visual viewport keeps the focused textarea visible.
- 5: desktop and mobile selection tests assert the pill first (anchored to the selection) and the popover only after click/tap; the mobile test uses real input, not injected ranges; double-click selection surfaces the pill on desktop.
- 6: deploy config test asserts `cdn.tldraw.com` is allowed in `img-src`, `font-src`, and `connect-src`.
- 7: toolbar test asserts one group and no dead gap between Fit and Export on desktop and mobile.
- 8: mobile tests inject document overflow and a panned visual viewport and assert the shell and toolbar stay inside the visible region; the follow-up sequence asserts a 16px field, an unchanged toolbar box, and a tappable handle.
- 9: mobile test grows the simulated visible viewport past `svh` and asserts the canvas fills the shell to its bottom edge.

## Manual verification

- Run `make start`.
- Open `/` and inspect the phone frame at desktop and mobile widths.
- Sign in, set the app to a 390×844 viewport, and inspect the toolbar on the landing frame and inside the app.
- Record the results in the final report.
