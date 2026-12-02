# BurrowAI

Cloud-synced, BYOK, web-first rabbitholing. Deep dives branch; chat bubbles can't.

A burrow is an infinite canvas of cards. Each card starts from a question or a selected passage, and answers branch into new cards. The agent, its tools and every provider key stay server-side; answers stream to the browser as Markdown.

## Quick start

Requires Docker and Node 22.18+ (the images use Node 26).

```sh
make start   # build and serve at http://localhost:9994
make seed    # fresh stack with two demo burrows on the local test provider
make logs    # follow API logs
make stop
```

Sign in with any email address; the API mails a six-digit code. There are no passwords.

`make start` creates `apps/api/.env` when missing, generates `AUTH_SECRET` and the VAPID keys, and refuses to start until SMTP and `APP_ORIGIN` are configured. `make seed` also needs `LOCAL_TEST_LLM_PROVIDER`, `LOCAL_TEST_LLM_MODEL` and `LOCAL_TEST_LLM_API_KEY` in that file.

## Configuration

API configuration lives in `apps/api/.env`:

| Variable | Purpose |
| --- | --- |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM` | Send login codes. Required. |
| `APP_ORIGIN` | Comma-separated browser origins allowed to send state-changing requests. localhost is always allowed. |
| `AUTH_SECRET` | 32+ characters. Signs sessions and seals provider keys; generated when missing, required in production. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push. `make env` generates the keys and prompts for a `mailto:` or `https://` subject. |

Optional: `PORT` (8787), `DATA_DIR`, `LOG_FORMAT` (`json` or `text`), and `ALLOW_PRIVATE_PROVIDERS=1` for a loopback model endpoint in development.

Model and search providers are per-user and set in Settings. Saving one verifies it with a small request, then stores the key sealed with AES-GCM.

## Use

1. Ask a question, optionally with images or PDFs.
2. The agent researches and validates before the first token; the answer streams in with a title, sources and follow-ups.
3. Branch from an answer or a text selection. A branch carries the lineage root→node, never its siblings.
4. Drag, resize, rename, delete with undo; positions and the camera persist server-side.
5. Export the canvas as standalone HTML, or install the app as a PWA with opt-in completion notifications.

Out of scope: MCP, share links, `.rabbithole`/PNG/SVG export, notes and reactions. This is a web app only.

## Contracts worth knowing

The answer header arrives before the body so it can be parsed while streaming:

```
TITLE: TCP congestion control
FOLLOWUPS: Why does slow start double per RTT? | When does CUBIC beat Reno?
```

Sources are not model output: each `https` URL in the raw search response becomes one source, titled by its URL. Follow-ups are 2–3 questions (3–5 for a root). Answers are Markdown rendered with GFM, KaTeX, Mermaid and highlight.js; raw HTML is never enabled.

The agent is a LangGraph state machine — `generate ⇄ search → validate ⇄ repair → stream` — with pure nodes and model, search, DB and SSE as adapters. Prompts are rebuilt per call; only completions are persisted.

## Develop

```sh
npm run dev   # web on http://localhost:5173, proxying /api to 8787
npm run api   # API alone on http://localhost:8787
npm run lint  # tsc --noEmit
npm test      # Playwright; starts the mock API, SMTP, push and model it needs
```

- `apps/web` — React, Vite, Tailwind, shadcn/ui, React Flow.
- `apps/api` — Hono on Node, LangGraph.js, `node:sqlite`, SSE.
- `packages/types` — shared state, node and event contracts.
- `db/migrations` — schema, applied on boot.
- `docs/` — `PLAN.md` for sequencing, `mN.md` per milestone.

API logs are one structured line per event on stdout; `docker compose logs -f api` follows them, and `LOG_FORMAT` overrides JSON vs `key=value`.
