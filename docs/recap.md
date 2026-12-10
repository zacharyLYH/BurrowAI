# Recap podcast

Status: implemented.

## Purpose

Turn a whole burrow into a short, two-host audio recap for the person who built
it. The job is recall and reconnection, not first-time teaching: jog memory,
name connections between branches, surface a gap, and send the listener back to
one card.

Not a general podcast feed. Not a video. Not a delta recap. One burrow, one
recap.

## Terms

- **Recap** — the generated audio artifact and its stored script.
- **Host** — one of two fixed scripted personas:
  - **Mira** — female, the listener's stand-in. Asks the simple, blunt version of
    the question; never explains or adds a fact.
  - **Theo** — male, knows the burrow. Answers high level first, then the
    example or detail. Never asks a question.
- **Turn** — one spoken utterance by one host.
- **Writer** — agent that drafts and revises the dialogue.
- **Critic** — separate agent, fresh context each round, that reviews the script.
- **Round** — one critique plus, if needed, one revision.

## Product flow

1. In a burrow, the user picks **Catch up** in the toolbar. That opens the
   recap sidebar, where plain language explains the whole-burrow podcast and a
   **Start catch up** button begins the next generation. With no Speech
   provider, the toolbar opens a prompt with a shortcut into Settings →
   Providers → Speech instead.
2. The API snapshots the burrow and starts a background recap job.
3. Writer drafts the dialogue.
4. Critic reviews in a fresh context and returns issues.
5. Writer revises against those issues. Repeat, max 3 rounds.
6. On pass, synthesize every turn with local TTS.
7. Assemble the turns into one MP3.
8. The recap appears in the burrow with a player and an optional transcript.

The user never approves a script before generation; they only acknowledge the
burrow-wide generation itself. They judge the audio, then regenerate if needed.
The script is stored, not gated.

## Scope

In:

- Whole-burrow recap only.
- Two fixed voices: `af_heart` (Mira), `am_michael` (Theo).
- 4–6 minutes, 650–900 spoken words.
- Many recaps per burrow. Each generation is a new row and a new MP3. Nothing
  overwrites.
- Script review loop with structured outputs.
- Per-turn TTS and audio assembly.
- Playback, download, optional transcript, regenerate.

Out:

- Chapters or chapter timestamps.
- ASR, transcript diff, audio QA gates.
- Delta recaps.
- Remotion or video.
- Music, sound effects, overlapping speech, laughter.
- User-selected voices or extra personas, v1.
- Public share links, podcast feeds, publishing.
- Languages other than English, v1.

## Agents

Both agents return strict JSON. The provider is asked for a JSON schema; the API
validates every reply against the same schema. Invalid output gets one repair
attempt with the validation error, then the job fails.

### Writer

Input:

- Snapshot of all burrow cards: id, title, body, lineage, sources.
- User predictions and gap explanations when present.
- Shared recap rules.
- On revision: current script plus the critic's issues.

Output schema:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["title", "turns"],
  "properties": {
    "title": {"type": "string", "minLength": 1, "maxLength": 80},
    "turns": {
      "type": "array",
      "minItems": 8,
      "maxItems": 80,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["speaker", "text"],
        "properties": {
          "speaker": {"type": "string", "enum": ["mira", "theo"]},
          "text": {"type": "string", "minLength": 1, "maxLength": 600}
        }
      }
    }
  }
}
```

The writer returns the whole script every time. No patches.

### Critic

Fresh context every round. It sees only the burrow, the current script, and the
shared rules. It does not see the writer's reasoning or earlier critiques. It
does not rewrite.

Output schema:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["issues"],
  "properties": {
    "issues": {
      "type": "array",
      "maxItems": 20,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["severity", "category", "turn", "problem", "fix"],
        "properties": {
          "severity": {"type": "string", "enum": ["blocker", "major", "minor"]},
          "category": {
            "type": "string",
            "enum": [
              "grounding",
              "synthesis",
              "coverage",
              "persona",
              "spoken",
              "pacing",
              "length",
              "ending"
            ]
          },
          "turn": {"type": "integer", "minimum": 0},
          "quote": {"type": "string"},
          "problem": {"type": "string"},
          "fix": {"type": "string"}
        }
      }
    }
  }
}
```

`issues: []` means nothing left to say. `turn: 0` means the issue applies to the
whole script.

### Pass rule

- **Blocker** — unsupported claim, invented fact, unsafe content.
- **Major** — fails the job: summary instead of synthesis, wrong persona,
  visual reference, over budget, no takeaway, or two narrators instead of a
  question-and-answer conversation.
- **Minor** — style nit, repetition, one awkward line.

Pass when there are no blockers and no majors. Minors may ship.

Max 3 critique/revision rounds. If a blocker or major remains after round 3, the
job fails with a clear error. Do not publish a recap that failed grounding or
the job itself.

## Script rules

Shared by writer and critic in `recap-rules.md`, so they cannot drift.

- Audio-only: no Markdown, headings, bullets, tables, URLs, citations read
  aloud, code, emoji, or math symbols.
- No visual deixis: never “as you can see”, “this chart”, “below”, “in the table”.
- Spoken forms: “30 percent”, “H T T P three”, “Kokoro”. Numbers, units,
  acronyms, equations get spoken.
- No scrollback: repeat the subject, avoid pronoun chains, one idea per
  sentence, mostly under 25 words.
- 650–900 words. Hard budget.
- The writer selects 3–5 anchor ideas from the whole burrow. Not one turn per
  card.
- At least two real connections across branches: shared mechanism, tension,
  contradiction, analogy, or dependency.
- Use the user's own path when available: prediction, gap, branch choice,
  follow-up.
- Cold open on Mira's question. No “welcome back to the podcast”, no housekeeping,
  no outro thanks.
- End by sending the listener back to one specific card.
- Question and answer, never two narrators. Mira asks. Theo answers. Every Mira
  turn is a question; every Theo turn answers the question Mira just asked.
- Theo answers high level first: the plain sentence comes before the mechanism,
  the example or the number.
- Mira asks the simple version, in one sentence, and names the subject instead of
  saying “that” or “this”. She never explains and never adds a fact.
- Mira's questions are naive, not ignorant: she asks for the plain version of a
  real idea from the burrow, never “what is a packet” from zero.
- Theo never asks a question, and never answers a question he asked himself.
- A follow-up is optional. At most one drill-down per answer; otherwise Mira
  moves to the next idea. Not every answer becomes a two-step interview.
- Mira usually speaks one sentence. Theo usually speaks two or three. Never let
  either host monologue.
- No stage directions, fake laughter, crosstalk, or overlapping speech.

## Orchestration

```text
create recap row (id, burrow_id)
  → snapshot burrow
  → writer draft
  → for round 1..3:
       critic (fresh context)
       if no blocker/major: pass
       writer revision with issues
  → if not passed: store the error, fail
  → persist accepted script
  → TTS each turn
  → assemble MP3 to /data/recaps/<id>.mp3
  → set audio_path, ready
```

Job states live in memory, not in the table: `drafting`, `reviewing`,
`synthesizing`, `assembling`, `ready`, `failed`. They drive progress UI only.

Durable state is four values per row:

- `error = ''`, `script = ''` — no accepted script. Draft and review.
- `error = ''`, `script != ''`, `audio_path IS NULL` — script accepted, audio
  missing. Synthesize and assemble.
- `audio_path != NULL` — ready.
- `error != ''` — failed; keep the reason and anything already accepted
  (a script survives a TTS failure). Never resume automatically.

This works only because of two atomic boundaries:

1. **Write the script only after the critic passes.** Never persist a draft that
   failed review. Then a non-empty script means “accepted”, not “some draft
   exists”.
2. **Write `audio_path` only after the final MP3 rename.** Then a non-null path
   means “playable”, not “some audio file exists”.

A row is created only when the user asks for a recap, and each ask creates a new
row and a new file. Nothing is overwritten. An empty row with no live job and no
stored error is swept, so “no row” means “not requested”, not “failed”. A failed
row stays with its reason, so a failure is never indistinguishable from silence.

The job runs in the API process, not inline in the create request. One active job
per burrow; an in-memory map prevents duplicates while the process lives. On
restart, in-memory jobs die and boot recovery reads the durable rows: an empty
script starts the writer/critic again, an accepted script only rebuilds the
audio. Boot keeps the newest incomplete row per burrow (one job per burrow),
deletes superseded empty drafts, leaves older accepted scripts visible, skips
failed rows, and sweeps temp files and any MP3 whose recap row is gone. An
incomplete row is resumable; an asset without a row is unreachable and deleted.
Recovery never reads traces.

The client polls or follows the existing progress stream for the in-memory job
state. The database is not the progress journal; traces are.

## TTS and audio

Call localhost-ai's OpenAI-compatible endpoint:

```http
POST /v1/audio/speech
Authorization: Bearer <configured speech key>
Content-Type: application/json

{"model":"kokoro","input":"...","voice":"af_heart","response_format":"wav","speed":1.0,"stream":false}
```

- One request per turn. Voice from `speaker`: `mira → af_heart`,
  `theo → am_michael`.
- Non-streaming: wait for the complete WAV per turn. A turn is one question or a
  two-to-three sentence answer, so the clip is short and the local model returns
  it quickly. Streaming buys nothing here and complicates assembly, retries and
  gap insertion.
- State `stream: false` explicitly; do not rely on the runtime default.
- `response_format: "wav"` for lossless turn-level assembly.
- 30 s timeout per turn, 2 retries, sequential.
- Retry only the failed turn. Never re-synthesize the whole recap for one bad
  clip.
- Assemble with ffmpeg: concatenate turns with 200 ms silence between them.
- Final output: mono MP3, 96–128 kbps.
- No music, no ducking, no effects.

Assembly:

1. Write turn WAVs as `000.wav`, `001.wav`, … in a job temp dir.
2. Generate one `silence-200ms.wav` at the same rate/channels.
3. Build a concat list alternating turn and silence, with a small head/tail
   silence.
4. Decode and re-encode to a normalized WAV so every input has the same sample
   format, sample rate and channel count.
5. Encode the final MP3. Probe duration with `ffprobe`.
6. Rename `.part` to final, then delete the temp dir.

Use the concat demuxer, not one giant `filter_complex` with 50 inputs:

```sh
ffmpeg -f concat -safe 0 -i concat.txt -ar 24000 -ac 1 -c:a pcm_s16le assembled.wav
ffmpeg -i assembled.wav -c:a libmp3lame -b:a 96k -ac 1 -ar 24000 recap.mp3
```

A concat list needs one path per line, with `file '...'` and shell-safe quoting.
Add 200–300 ms of silence at the start and end so players do not clip the first
or last word. If the two voices differ in loudness, apply one final `loudnorm`
pass; do not normalize each turn separately.

The speech endpoint is user config, surfaced in the sidebar exactly like the
language model and search: **Settings → Providers → Speech**, with base URL,
model (default `kokoro`; any OpenAI-compatible speech model) and API key,
verified with one small request and stored encrypted on the user row. Never
browser-visible.

`ffmpeg` must exist in the API image.

Store the final MP3 at `/data/recaps/<recapId>.mp3`; keep turn WAVs only in a
temp directory during assembly and delete them when the job finishes. Write to
a `.part` file, then rename, so a crash never leaves a playable half-file.
`audio_path` is the only audio metadata; file size comes from `stat`, duration
from the audio element.

Serve `GET /api/burrows/:id/recaps/:recapId/audio` from the stored path after the
ownership check. Use `createReadStream(path, {start, end})` for HTTP Range:
`Accept-Ranges: bytes`, `206` plus `Content-Range`, and `416` for an invalid
range. The recap id is immutable and audio is never overwritten, so use
`Cache-Control: private, max-age=31536000, immutable`.

Deployment note: the API runs in Docker and localhost-ai binds `127.0.0.1` on
the Mac. `127.0.0.1` inside the container is not the host. Point the Speech
provider in Settings at a host the API container can reach: run the API on the
host during development, expose localhost-ai on a private Docker-reachable
address, or put both on the same Docker network with host access. Same SSRF
rules as the other providers apply.

## Persistence

New migration `005_recaps.sql`. Many rows per burrow.

```sql
CREATE TABLE IF NOT EXISTS recaps (
  id TEXT PRIMARY KEY,
  burrow_id TEXT NOT NULL REFERENCES burrows(id) ON DELETE CASCADE,
  script TEXT NOT NULL DEFAULT '',
  audio_path TEXT,
  error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS recaps_by_burrow ON recaps(burrow_id, created_at DESC);
```

- `script` is the accepted structured writer output. Empty until the critic
  passes.
- `audio_path` points at `/data/recaps/<id>.mp3`; audio bytes never go in SQLite.
- `error` is the user-facing failure reason. Empty while a row is pending or
  ready; set when generation fails so the attempt and its reason survive a
  restart.
- `created_at` orders the list. No content hash: with one snapshot per
  generation, “current burrow changed” is not the same as “this audio is
  invalid”, and the writer does not expose exactly which cards it used.
- Critic history and round count are trace/log data, not recap columns.
- Delete the audio file when the burrow or recap row is deleted.

Insert the row when the user asks. If the job fails before the script is
accepted, keep the row and write `error`; there is no draft to publish, but the
attempt stays visible. If it fails after the script is accepted, keep the row
with `audio_path IS NULL` and `error` so the reason is visible and a TTS-only
retry remains possible. A retry reuses that row: it clears `error` and runs the
same job again, so the sheet's one entry moves from failed back through progress
to ready. A cancelled attempt with no accepted script still deletes its row. If
the process dies mid-job, boot resumes only rows with an empty `error`; a retry
cleared its error before launching, so it is resumable too.

Derived state per row:

- `scripting` — script empty, no error; a job is live.
- `synthesizing` — script exists, audio missing, no error; retry TTS.
- `ready` — script and audio exist.
- `failed` — `error` is set; keep the row and show the reason.

An empty script row with no live job and no error is swept on boot (or
superseded by the newest one); it is not shown.

Retention: a 4–6 minute MP3 is roughly 3–6 MB at 96–128 kbps. Keep many recaps
per burrow and let the user delete them; no automatic pruning in v1. If disk
pressure appears later, add a per-burrow cap (keep the newest N) — never
silently overwrite an existing recap.

## API

- `POST /api/burrows/:id/recaps` — create a new recap. Returns `202`.
- `POST /api/burrows/:id/recaps/:recapId/retry` — reuse a failed recap row and
  run it again. Returns `202`; `409` when the row is ready or a job is live.
- `GET /api/burrows/:id/recaps` — list, newest first, with derived state and live
  job state when one exists.
- `GET /api/burrows/:id/recaps/:recapId` — one recap and its script.
- `GET /api/burrows/:id/recaps/:recapId/audio` — MP3 with Range support.
- `DELETE /api/burrows/:id/recaps/:recapId` — remove one recap and its audio.

All routes use the existing user ownership checks. Recap content and audio are
never public. One active generation per burrow; many recaps may exist at rest.

## UI

- **Catch up** sits front and center in the toolbar, not on the canvas as a
  node, and is always visible. It opens the recap sidebar; starting and
  regenerating both live there, next to earlier recaps and live progress.
  Missing speech routes the user into Settings; live progress shows a skeleton
  of the script being written.
- Every generation is contained in a card. The player holds the newest, and
  earlier audio lives in an **Earlier recaps** list where each row can be
  replayed or deleted (destructive); the transcript follows in its own card.
  Retrying a failure reuses its card instead of adding another entry.
- The Speech provider lives in the Settings sidebar beside the language model
  and web search; users type its endpoint, model and key there. Any
  OpenAI-compatible speech endpoint and model name works (default `kokoro`).
- Progress states show drafting, review round, synthesis turn, assembling.
- Each ready recap has play/pause, scrub, speed, download, transcript and delete.
- Optional collapsed transcript from the stored script. No chapters.
- No stale badge. Show “generated 2 days ago” and let the user make another.
- Failure shows the stored error (or the live one while the job is in memory)
  and a retry action. Never a stuck spinner, and never an empty sheet after a
  reload.

## Observability and notifications

One `recap` trace per generation. The root links the recap row and records the
snapshot (`snapshotCards`, `snapshotWords`, `omittedCards`) and, once accepted,
`rounds`, `turns`, `words`.

- `recap.writer` per draft/revision: `round`, `revision`, `cards`, then the
  accepted `title`, `turns` and `words`.
- `recap.critic` per review: `round`, script `turns`/`words`, then `issues`,
  `blockers`, `majors`, `minors`, `categories` and `problems`.
- `model.attempt` nests under the agent span that made the call, so a schema
  repair is visible as two attempts under one writer span.

This is the prompt-tuning record: which round produced what, how large the
script was, and exactly what the critic objected to. The script itself stays in
the recap row.

Completion sends one generic push through `push.notify` with `kind: "recap"`
and the burrow id (no title, question or script content). A terminal failure
sends `kind: "recap-failure"` with the same generic shape, so a background job
that dies never leaves the user waiting for audio. Both carry `recapId`, which
scopes the notification tag to that recap and is the deep link back to it:
clicking the notification opens the Recaps sheet with the recap selected. The
trace stores the push outcome as a child span. User-initiated cancels and
deletes push nothing.

## Limits and failure handling

- Empty or one-card burrow: fail with “Not enough burrow to recap.”
- Very large burrow: cap the writer input at 60 cards or 40k words. If over,
  select by lineage and recency and tell the user what was omitted. Do not
  silently truncate.
- TTS unreachable, bad key, missing voice, ffmpeg failure: fail the job with a
  specific error; retry a single turn before failing the job.
- Model structured-output failure: one schema repair, then fail.
- Critic exhaustion: fail if blockers/majors remain.
- Burrow deleted mid-job: cancel and delete partial files.
- Server restart: the in-memory job dies; boot recovery requeues the newest
  incomplete row per burrow. Empty script → full generation; accepted script →
  audio only. Temp files are swept. Failed rows are not resumed; their stored
  `error` stays visible.

## Tests

Unit:

- writer and critic schema validation, including bad speaker and extra fields;
- word budget and turn-count checks;
- pass rule: blockers/majors fail, minors pass, max 3 rounds;
- a failed review keeps the row with `error` and no script; a passed review
  persists the script;
- prompt renderer includes burrow snapshot, rules, personas, and prior issues.

Integration:

- boot recovery rebuilds audio from an accepted script without calling the
  model, regenerates a script for an empty draft, and leaves failed rows alone;
- mock writer/critic provider returns valid and invalid JSON;
- traces separate writer/critic rounds, carry critic findings, and nest the
  provider attempts and repair attempts under the right agent;
- a major that never clears shows three alternating rounds and an error root;
- a finished recap sends one generic `kind: "recap"` push, traced on the run;
- a failed recap sends one generic `kind: "recap-failure"` push with its
  `recapId`, traced on the run, and a retry reuses the same row;
- a recap notification link opens the sheet with that recap selected;
- a retry that succeeds turns the same failed row into a ready recap;
- mock TTS returns known WAVs; assert turn count, gaps, final duration;
- one failed TTS turn retries without re-synthesizing the rest;
- two generations create two rows and two MP3s, neither overwritten;
- deleted burrow cleans up every recap audio file;
- boot sweep deletes an MP3 whose recap row is gone and keeps one whose row
  remains.

Playwright:

- Catch up → sidebar → start → progress → player → transcript;
- generate again → second recap appears in the list;
- failure state with retry.

Live smoke, local only:

- one turn through localhost-ai, two voices;
- full recap on a small fixture burrow;
- listen once. Automated audio QA is deliberately out of scope.

## Acceptance

- A 10–20 card burrow produces a 4–6 minute MP3 with two distinct voices.
- The script passes the critic with no blocker/major within 3 rounds.
- The transcript contains no Markdown, URLs, visual references, or chapter
  structure.
- The player works, scrubs, downloads, and survives reload.
- Generating again adds a recap; it never overwrites an older one.
- A finished podcast notifies subscribed devices without leaking its content.
- No ASR, no chapter timestamps, no Remotion.
