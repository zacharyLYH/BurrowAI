# Surprise me — start a burrow from a random Wikipedia topic

## Summary

Add a **Surprise me** action to the new-burrow dialog. The dialog gets two tabs:

- **I have a curious question** — today's composer, unchanged.
- **Teach me something random** — a short explainer and a prominent **Surprise me** button.

One click on **Surprise me** fetches ten random Wikipedia pages, picks the most notable and readable one, formats it into a question, and starts the burrow with that question. There is no preview, confirmation, or second step: the user lands in the burrow and the formatted result is the root card's `origin.question`.

No API route, schema, migration, or node type. The feature is entirely client-side and reuses the existing create-and-ask path.

Use **Surprise me** as the action name everywhere. Use the exact tab labels above. There is no separate entity name; the result is just the question string.

## Goals

- Remove the blank-page moment in one click.
- Make the random result feel notable and readable, not like a Wikipedia stub.
- Show a clear alive state while the external call and the burrow start are in flight.
- Keep the implementation frontend-only and disposable if the feature flops.

## Non-goals

- Previewing or rerolling the topic before starting. The user can start another burrow if they dislike it.
- Surprise me as a child branch or random tangent.
- A daily Surprise me card on the landing page.
- Personalization from the user's existing burrows or interests.
- A second or third source.
- Server proxy, cache, or central rate limiting.
- Storing source metadata separately from the question.
- A new prompt directive. The existing root directive already asks for orientation.

## Wikipedia source

Use the MediaWiki Action API. `page/random/summary` has no filter parameters; every response is one independent lottery draw. The Action API can sample ten pages in one request, which is the whole steering mechanism.

```
https://en.wikipedia.org/w/api.php
  ?action=query
  &generator=random
  &grnnamespace=0
  &grnlimit=10
  &prop=extracts|description|pageviews|info
  &inprop=url
  &exintro=1
  &explaintext=1
  &exlimit=10
  &format=json
  &formatversion=2
  &origin=*
```

- `origin=*` is required for CORS, not just the response header.
- Send `Api-User-Agent: BurrowAI/1.0 (<APP_ORIGIN>)`. Browsers cannot set a normal `User-Agent`, and Wikimedia's policy explicitly provides `Api-User-Agent` for browser JS.
- `formatversion=2` makes `query.pages` an array.
- `pageviews` returns the last 60 days. Sum the values for a relevance signal.
- `grnlimit=10` is **one HTTP request that returns ten pages**, not ten requests.
- Ignore the `continue` field. Ten candidates are enough; do not follow it.

### Rate limits and etiquette

Wikimedia's 2026 limits are per-minute and enforced per client:

| Client | Limit |
| --- | --- |
| Unidentified, IP only | 10 req/min |
| Browser, unauthenticated | 200 req/min |
| Compliant `User-Agent` | 200 req/min |

- One click sends **one** request. Even a burst of 50 new burrows per minute stays under the browser limit.
- Ten is also the maximum `grnlimit` for an anonymous client, so it is the natural cap. Keep it.
- Concurrency stays at one. The button is disabled while a request is in flight; no parallel prefetching or background polling.
- On `429`, honor `Retry-After` and disable **Surprise me** for that duration (default 5s). Do not retry immediately.
- On a network error or `5xx`, one retry is allowed. Cap the whole click at two requests: the first batch, plus one fresh batch if every candidate was rejected.
- The request is interactive, so no `maxlag` and no server-side cache. If this ever moves behind our API, all users share one IP and the 10 req/min unidentified bucket becomes real; add caching and backoff then.

### Candidate filtering

Reject a candidate when:

- `extract` is missing or shorter than ~200 characters.
- `description` or `title` starts with `List of`, `Index of`, `Outline of`, `Timeline of`, or `Glossary of`.
- `title` matches `^NGC \d+` or is a bare year (`^\d{3,4}$`).
- `extract` is the one-line taxobox pattern: `is a species of`, `is a genus of`, `is a village in`, `is a river in`, `is a canal in`, `is a railway station`.

### Scoring

Score the survivors:

- **+2** for a Wikidata `description`.
- **+ up to 4** for extract length, normalized against 800 chars.
- **+ up to 6** for pageviews, on a log scale.
- **+1** when the description names a broadly intelligible role: scientist, writer, artist, musician, politician, philosopher, inventor, mathematician, film, novel, theory, war, battle, company, architect, composer.
- **−2** for taxonomy, astronomy, or geo-stub wording: species, genus, moth, beetle, asteroid, galaxy, river, canal, village, municipality, railway station, album, single, song.
- **−3** for list/index/outline pages.

Pick the highest score; break ties randomly. If every candidate is rejected, fetch one fresh batch. If that also yields nothing, show the error state.

This is a quality steer, not a guarantee. Ten draws plus pageviews removes most stubs and lists; it can still surface an obscure but real article.

## User flow

1. Open **New burrow**. The dialog opens on **I have a curious question**, as today.
2. Switch to **Teach me something random**. The panel shows a one-line explainer and the **Surprise me** button.
3. Click **Surprise me**.
4. The button enters a loading state with a spinner and "Finding a topic…". Tabs stay put and the dialog can still be closed; the rest of the dialog is disabled.
5. The client fetches, steers, and formats the result. On a slow request, the label changes to "Still looking…" after ~4s so the user knows the request is alive.
6. On success, the dialog shows "Starting burrow…" while the burrow is created and the root ask begins.
7. The dialog closes, the new burrow is selected, and the root card is pending with the formatted question as its origin. The answer streams normally.

One click from **Surprise me** to a running root. No intermediate screen.

## Formatting rule

The formatted question must be **one paragraph**. `titleFromAsk` takes the first 60 chars of the last paragraph; a second paragraph would make the instruction the title. Keep the subject at the start and the source link at the end.

```
Wikipedia: "{title}" — {description}. {extract, 1-2 sentences} What's the story here? (Source: {fullurl})
```

- Cap the whole question at ~1200 chars.
- `extract` is plain text because of `explaintext=1`; do not use HTML `displaytitle`.
- Ask an open question ("what's the story"), not a yes/no one, so the root directive can map territory.
- Include the URL in the text. With no schema change, this is the only way the citation survives copy and export. Wikipedia text is CC BY-SA and needs visible attribution.
- The question names Wikipedia, not the action. "Surprise me" is the button, not a prefix on every card.

## UI

### Tabs

Use shadcn **Tabs**, Radix-based, matching the repo's existing primitives. The linked Base UI variant would add a second primitive library for one component; not worth it. `@radix-ui/react-tabs` is already in the tree but not declared; add it to `apps/web/package.json` and vendor `ui/tabs.tsx` in the existing shadcn style.

- `TabsList` spans the dialog width, two equal triggers.
- Labels: **I have a curious question** and **Teach me something random**.
- Default tab: **I have a curious question**.
- Switching tabs preserves both drafts: typed text, attachments and prediction stay when moving to random and back. Keep both panels mounted with inactive content hidden, so the composer and its FilePond input survive the switch.
- Disable both triggers while a Surprise me request is in flight. Closing the dialog stays available and cancels the request.
- On mobile, keep both labels on one line with `text-xs` and tight padding; allow two lines rather than truncating.

### Tab 1 — I have a curious question

Today's dialog body, unchanged: textarea, attachment picker, prediction field, hint, error, Start.

### Tab 2 — Teach me something random

- One-line explainer: "A notable Wikipedia topic, formatted into a question."
- Full-width **Surprise me** button, the only primary action in this tab.
- No textarea, no attachments, no prediction.
- Error and loading copy appear directly below the button.

### Effect

Use the MagicUI **Shiny Button** effect on **Surprise me**: a soft diagonal highlight sweeps across the button face, slow at rest (~4s cycle) and faster on hover, plus a small inline sparkle icon.

- Port it CSS-only, the same way `ShineBorder` and `BorderBeam` are already vendored. `motion` is installed, but CSS keeps it deterministic and reduced-motion friendly.
- Keep the app's primary button tokens; do not hard-code MagicUI's dark-only colors.
- Disable the sweep under `prefers-reduced-motion`.
- Do not wrap the button in `BorderBeam`. That effect already marks active cards and drawers; reusing it here dilutes the signal.
- Reserve the button's height and width in all states so the dialog does not jump.

### Loading

- On click, the button is disabled and shows a spinner plus "Finding a topic…". Pause the shine; a moving shine plus a spinner is noise.
- After ~4s without a result, change the label to "Still looking…". No fake percentages or progress bars.
- After the result arrives, change to "Starting burrow…" while the burrow and root ask are created.
- Keep the status in an `aria-live="polite"` region, and set `aria-busy` on the button.
- Disable tab switching, the textarea and Start while the flow is in flight.

### Error

- Show an inline error below the button, using the dialog's existing error styling.
- Default: "Couldn't find a topic. Try again."
- On `429`: "Wikipedia is busy. Try again in a moment." Disable the button for the `Retry-After` duration.
- Re-enable the dialog, restore the **Surprise me** label, stay on the random tab.
- The typed-question tab remains fully usable.
- A second click retries the whole flow.

## Title and collision

The burrow is created with `titleFromAsk(question) || "New burrow"`, then the root run renames it to the model-generated title. A repeated topic can therefore hit `burrows_unique_title` before the model ever runs.

- Only a Surprise me create suffixes the title: the user did not type it, and a repeated Wikipedia topic should not fail the start.
- Retry creation with ` (2)`, then ` (3)`, up to three attempts.
- Keep the question unchanged; only the burrow title is suffixed.
- `titleFromAsk` is capped at 60 chars, so a suffix stays inside `TITLE_MAX`.
- If all attempts collide, surface the original duplicate-title message.
- A typed question keeps today's behavior: a case-insensitive duplicate is rejected, not silently renamed.
- After the root runs, `renameBurrowToRoot` silently keeps the current name on collision. Expected; not a Surprise me concern.

## Edge cases

| Case | Behavior |
| --- | --- |
| Dialog closed mid-fetch | Abort; do not create a burrow. |
| Double click | Button is disabled on the first click; one flight. |
| Request hangs | 5s timeout; one retry on network/5xx; then error. |
| Wikipedia `429` | Respect `Retry-After`; no immediate retry; show "busy" copy. |
| Ten candidates all rejected | Fetch one fresh batch; then error. |
| Offline | Fetch fails; same error state. |
| Tab switch during loading | Disabled; no lost state, no second request. |
| Text, attachments or prediction present | Preserved in tab 1, ignored by Surprise me. |
| No model configured | The burrow and root are still created; the existing model prompt governs the answer. |
| Duplicate burrow title | Suffix retry, up to three attempts. |

## Constraints and accepted tradeoffs

- **No backend:** the Wikipedia Action API is CORS-open and keyless, so this ships client-only.
- **No persistence:** the result exists only as the `origin.question` string. Retry, copy, export and recap work because they already read `origin.question`.
- **No preview or reroll:** one click commits. Disliking the topic means starting another burrow. This is the deliberate simplicity cost.
- **No cache or central rate limit:** repeated clicks call Wikipedia directly. The button is disabled while a request is in flight; one request per click, two at most.
- **No server-side UA control:** the browser sends its own UA. Wikipedia accepts the `Api-User-Agent` request header specifically for this case.
- **CSP:** the serving nginx config must include `https://en.wikipedia.org` in `connect-src`. Vite in development sends no CSP, so a dev-server test cannot catch this; the Docker smoke check asserts the real header.
- **No personalization:** steering uses pageviews, descriptions and extract quality, not the user's history. "Relevant" means notable, not tailored.
- **No raw-text storage:** the card's origin block shows the formatted question, not a separate source field. If the raw extract must remain separately visible later, that requires a schema change and is out of scope.
- **Prompt injection:** external text goes into the question. Cap length and strip HTML; treat it as untrusted user input, no stronger guarantee.

## Testing

Deferred until feature parity is confirmed, per `AGENT.md`. When ready, use Playwright route interception; no real Wikipedia calls.

- Surprise me → loading → burrow opens → root card is pending with the formatted question as `origin`.
- Slow request: spinner and "Finding a topic…" visible, then "Still looking…" after the threshold.
- Steering: mock ten candidates with a mix of stubs, lists and a good article; assert the good article is chosen.
- All candidates rejected → one fresh batch → success.
- All candidates rejected twice → inline error; typed question still works.
- `429` with `Retry-After` → button disabled for that duration; busy copy shown.
- Duplicate title → ` (2)` suffix, start succeeds.
- Double click → one burrow.
- Closing the dialog mid-fetch → no burrow.
- Tabs preserve the typed draft when switching.
- Mobile: tab labels stay legible; button and loading labels do not shift the dialog.
- Accessibility: loading status announced; `aria-busy` set; reduced motion disables the sweep.

## Success criteria

- One click from **Surprise me** to a running root.
- Loading state visible on every start; slow requests never look frozen.
- No disambiguation, list, or one-line stub becomes the root.
- No orphan burrows and no failed starts caused by a source outage.
- Zero backend or database diffs.
