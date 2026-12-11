# Web vitals audit

Local production build, Chromium, one cold load per profile. No header or
`Cache-Control` changes: every win below is payload, ordering, or deferred work.

Run it yourself:

```sh
npm run build
(cd apps/web && npx vite preview --port 4173 --strictPort)
node scripts/measure-vitals.mjs                        # landing
VITALS_URL=http://localhost:4173/sign-in node scripts/measure-vitals.mjs
```

Profiles: mobile = 390x844, 4x CPU, Fast 3G (1.6 Mbps down, 750 Kbps up,
150 ms RTT); desktop = 1280x800, no throttle. FCP/LCP/CLS come from
`PerformanceObserver`; INP is the longest real click on the page. Numbers move
run to run; treat them as direction, not a leaderboard.

## Landing

| Metric | Mobile before | Mobile after | Desktop before | Desktop after |
| --- | ---: | ---: | ---: | ---: |
| FCP | 3464 ms | 1260-1400 ms | 264 ms | 156 ms |
| LCP | 3464 ms | 1900-2040 ms | 300 ms | 156 ms |
| INP | 40 ms | 24-32 ms | 64 ms | 80-88 ms |
| CLS | 0 | 0 | 0.009 | 0.009 |
| Long-task time | 747 ms | 145-199 ms | 62 ms | 0 ms |
| Total bytes | 1.09 MB | 230 KB | 10.5 MB | 410 KB |
| JavaScript (gzip) | 457 KB | 105 KB | 457 KB | 105 KB |

On mobile the hero heading paints off 105 KB of JS instead of 457 KB. LCP is
now the walkthrough video's first frame; it lands in the same good band
instead of waiting on the script. Desktop used to fetch 7.8 MB of autoplay
`.webm` plus a 1.1 MB logo before the reader scrolled; both are gone from the
critical path. CLS is unchanged and already tiny.

## Sign-in

| Metric | Mobile before | Mobile after | Desktop before | Desktop after |
| --- | ---: | ---: | ---: | ---: |
| FCP | 3196 ms | 1356 ms | 144 ms | 84 ms |
| LCP | 3296 ms | 1464 ms | 164 ms | 84 ms |
| Total bytes | 505 KB | 145 KB | 505 KB | 145 KB |

Sign-in is public, so it should not pay for the canvas. It now loads the auth
screen and nothing else.

## What changed

1. **Route split.** `main.tsx` serves the landing from its own entry; `/app` and
   `/sign-in` lazily load `app-entry.tsx`. The workspace (`workspace.tsx`,
   React Flow, editors) is a second lazy hop after a session exists. The
   landing chunk dropped from 471 KB to 104 KB gzip.
2. **Sign-in split.** `app.tsx` only holds `AuthGate`; `App` is `React.lazy`.
   React Flow moved inside the workspace. `resetSettings` is imported only on
   the rare auth-expiry/sign-out path.
3. **Lazy media.** `useNearViewport` mounts a video's `source`, poster and
   caption track only when the player is within 300 px of the viewport. Below
   the fold, the box keeps its aspect ratio, so nothing shifts and no video
   byte is fetched.
4. **Small images.** The 1254x1254 / 1.1 MB `burrowai_logo.png` became
   `logo-96.png` (15 KB) for the header, sidebar and auth screen. Phones get a
   640x360 WebP walkthrough poster (19 KB) instead of the 150 KB desktop PNG.
   Dimensions stay on the `<img>` and on the video frame, so space is reserved.
5. **Deferred background work.** The service worker registers after `load`,
   and the landing's account probe starts after `load` instead of competing
   with the first paint.

## Regression guards

`tests/performance.spec.ts` pins the structural choices:

- the landing and `/sign-in` never request workspace, canvas, editor, Mermaid
  or Markdown modules;
- the landing paints without waiting for the account probe;
- `guide-*.webm` is not requested until its player scrolls near the viewport;
- the header logo is under 20 KB and carries width/height.

The measured numbers themselves stay in `scripts/measure-vitals.mjs`; a
millisecond assertion in CI would be a flake generator.
