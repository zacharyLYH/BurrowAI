---
name: playwright-test-isolation
description: Diagnose Playwright specs that pass alone but fail in the full suite because a worker reuses Node's module cache. Use when DATA_DIR, TRACE_DB_PATH, ports, or other env-based test state leaks between spec files.
---

# Playwright test isolation

Playwright reuses one worker process (and its module cache) across spec files
when `workers: 1`. A module that reads `process.env` at import time keeps the
first value for the rest of that worker.

## The trap

`apps/api/src/db.ts` resolves `DATA_DIR` and opens SQLite on first import.
`apps/api/src/audio.ts` resolves `recapsDir` from the same value.

Specs that call `testApp()` (`tests/app-harness.ts`) import
`apps/api/src/server.ts` → `db.ts`. Alphabetically earlier specs therefore fix
`DATA_DIR` before a later spec can change it.

Symptom:

- A spec passes alone and with its neighbor.
- Full suite fails only that spec, deterministically.
- Env-based paths point at one directory while the DB/audio module uses another.
- Example: `tests/recap-recovery.spec.ts` wrote an orphan MP3 to its own temp
  `dataDir`, but `sweepRecapFiles` looked in the earlier spec's `dataDir`, so the
  orphan survived.

## Rules

1. Never assume `process.env.DATA_DIR` set in `beforeAll` is what an
   already-imported module uses. Read the module's own value:
   `database.dataDir` from `apps/api/src/db.ts`.
2. Do not delete a directory the cached module still owns in `afterAll`; later
   specs in the same worker may still use it.
3. When the test really needs a process boundary, spawn one with
   `tests/spawn-api.ts` (see `tests/crash.spec.ts`). In-process imports are not
   a boundary.

## Verify the order

```sh
npx playwright test tests/burrow-api.spec.ts tests/recap-recovery.spec.ts
```

That pair reproduces the cache order without the full 9-minute suite.
