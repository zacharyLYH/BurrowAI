---
name: voice-eval
description: Run BurrowAI voice experiments against a DB snapshot. Use when evaluating writer prompts, recency blocks, critic strictness, LLM smell, or judging delivered cards.
---

# Voice eval

Four dev-only scripts in `apps/api/scripts/`:

- `eval-aligned.ts` — runs the real graph (writer → recency → critic → bounces),
  then scores the delivered body for meaningfulness, novice understandability, and
  LLM smell.
- `critic-audit.ts` — runs every answered node through the current critic and
  records accepted/blocked plus per-class problems.
- `eval-compare.ts` — pairwise-judges an aligned run against the stored baseline card.
- `critic-probe.ts` — sends one bad card and one stored node to the current critic.

They read a **DB snapshot** and the provider config stored in that DB. They never
write product data.

## Setup

Run from the repo root. Use the app's env file so `AUTH_SECRET` matches the
encrypted provider keys in the snapshot:

```sh
node --env-file=apps/api/.env apps/api/scripts/<script>.ts
```

Make a consistent snapshot. Do not copy `burrowai.db` alone if WAL is active:
`VACUUM INTO` folds the WAL into a standalone file.

```sh
docker compose exec -T api node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/data/burrowai.db");
db.exec("VACUUM INTO \"/tmp/burrow-snapshot.db\"");
'
TMPD="${TMPDIR:-/tmp}voice-eval"
mkdir -p "$TMPD"
docker compose exec -T api cat /tmp/burrow-snapshot.db > "$TMPD/burrowai.db"
```

`DATA_DIR` must point at the directory containing `burrowai.db`, with a trailing
slash:

```sh
DATA_DIR="$TMPD/" node --env-file=apps/api/.env apps/api/scripts/eval-aligned.ts
```

## eval-aligned.ts

Real graph, aligned writer + recency + critic, then judge.

```sh
DATA_DIR="$TMPD/" \
OUT_DIR="$TMPD/full" \
ROUNDS=2 \
node --env-file=apps/api/.env apps/api/scripts/eval-aligned.ts
```

Env:

| Var | Default | Meaning |
| --- | --- | --- |
| `DATA_DIR` | none | Snapshot directory containing `burrowai.db`. Required. |
| `OUT_DIR` | `$TMPDIR/aligned-eval` | Results, scores, summary. |
| `USER_ID` | `user_local_test` | Owner of the nodes and provider row. |
| `NODE_IDS` | built-in 8 nodes | Comma-separated node IDs. Labels are the first 8 chars. |
| `ROUNDS` | `2` | Fresh writer/critic runs per node. |
| `NODE_LIMIT` | all selected nodes | Smoke test with fewer nodes. |
| `JUDGE_ONLY` | off | Re-score existing `results.jsonl` without regenerating. |
| `MAX_ATTEMPTS` | `4` | Retries for empty/reasoning-only model replies. |

`JUDGE_ONLY=1` reads `OUT_DIR/results.jsonl` and writes
`OUT_DIR/scores-fair.jsonl` and `summary-fair.json`. Use it after changing the
judge prompt; it avoids paying for new generations.

Search is stubbed with “No search results.” This is a tools-off voice run. Do not
treat grounding failures as product behavior.

## eval-compare.ts

Pairwise-judge the aligned run against the stored baseline card for the same
question. Run it after `eval-aligned.ts`; it reads `OUT_DIR/results.jsonl`.

```sh
DATA_DIR="$TMPD/" \
USER_ID="user_local_test" \
OUT_DIR="$TMPD/strict" \
node --env-file=apps/api/.env apps/api/scripts/eval-compare.ts
```

Writes `comparisons.jsonl` and `comparison-summary.json` under `OUT_DIR`. The
baseline is the stored node markdown, so it can predate the current prompt. Report
that when comparing.

## critic-audit.ts

Runs every answered node for one user through the current critic.

```sh
DATA_DIR="$TMPD/" \
USER_ID="user_local_test" \
OUT="$TMPD/critic-audit.jsonl" \
node --env-file=apps/api/.env apps/api/scripts/critic-audit.ts
```

Writes one JSONL row per node and `critic-audit-summary.json` under `DATA_DIR`.
Rows include `accepted`, `classes`, `problems`, and `minors`.

This takes 5–10 minutes for ~34 nodes. Run it in the background. Use `OUT` so the
results survive stdout truncation.

## critic-probe.ts

Sends a deliberately bad card and one stored node to the current critic.

```sh
DATA_DIR="$TMPD/" \
USER_ID="user_local_test" \
NODE_ID="0eeafb4e-bba6-4c43-aef6-ea30ae789dae" \
node --env-file=apps/api/.env apps/api/scripts/critic-probe.ts
```

`BAD_BODY` can override the default bad card. It contains newlines, so prefer a
shell file or `$'line1\nline2'` quoting.

## Sharp edges

- **Snapshot consistency.** Use `VACUUM INTO`. Copying only the main DB while WAL
  has data gives a stale or broken snapshot.
- **`AUTH_SECRET` must match.** Provider keys in the DB are sealed with the app
  secret. A different secret makes the provider look unconfigured.
- **`DATA_DIR` must be correct at import time.** `db.ts` opens the DB when the
  script imports it. Do not change `process.env.DATA_DIR` after import.
- **Default nodes are user-specific.** The built-in 8 nodes belong to
  `user_local_test`. Set `USER_ID` and `NODE_IDS` for another snapshot.
- **Search is stubbed.** `eval-aligned` is tools-off. It answers from the model;
  grounding and citation behavior are not representative.
- **Graph runs are multi-call.** A run can include drafts, tool rounds, critic
  calls, and bounces. Budget time and tokens accordingly.
- **Stdout can truncate.** Always rely on `OUT_DIR`/`OUT` JSONL, not the terminal
  tail.
- **Judge is the same model family.** Scores cluster at 5. Use pairwise
  comparisons or human review for fine differences. The judge is a filter, not a
  ranking.
- **Baseline is stored content.** `eval-compare` compares against the node markdown in the snapshot, which may have been written by an older prompt. Do not call this a clean prompt-only A/B.
- **Prompt changes invalidate old scores.** Check `PROMPT_VERSION` in traces or
  rerun the full arm after editing prompts. A critic prompt change can move the
  block rate by a lot.
- **Strict vs lenient critic.** The same 34 old nodes went from 27 accepted/7
  blocked under the lenient critic to 6 accepted/28 blocked under the strict one.
  Report the critic version with the result.
- **`JUDGE_ONLY` needs results.** It reads the existing `results.jsonl`; run the
  generation pass first. It writes a separate fair-score file.
- **Do not delete the temp directory while a run is active.** A background audit can
  finish after you clean up and then fail its summary write with `ENOENT`. The
  per-node JSONL may survive, but the summary will not.
- **Provider overloads can fail a node.** `critic-audit` does not retry every node.
  A `System is overloaded` response is transient; rerun that node or the whole audit
  instead of treating it as a block.
- **Temp DB contains user data.** Delete the snapshot directory when done, after the
  background process exits.

## Quick recipe

```sh
# 1. snapshot
TMPD="${TMPDIR:-/tmp}voice-eval"
mkdir -p "$TMPD"
docker compose exec -T api node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/data/burrowai.db");
db.exec("VACUUM INTO \"/tmp/burrow-snapshot.db\"");
'
docker compose exec -T api cat /tmp/burrow-snapshot.db > "$TMPD/burrowai.db"

# 2. aligned writer + critic + judge
DATA_DIR="$TMPD/" OUT_DIR="$TMPD/full" ROUNDS=2 \
  node --env-file=apps/api/.env apps/api/scripts/eval-aligned.ts

# 3. pairwise vs stored baseline
DATA_DIR="$TMPD/" OUT_DIR="$TMPD/full" \
  node --env-file=apps/api/.env apps/api/scripts/eval-compare.ts

# 4. critic audit on the same snapshot
DATA_DIR="$TMPD/" OUT="$TMPD/critic-audit.jsonl" \
  node --env-file=apps/api/.env apps/api/scripts/critic-audit.ts

# 5. one bad card + one stored card
DATA_DIR="$TMPD/" NODE_ID="<id>" \
  node --env-file=apps/api/.env apps/api/scripts/critic-probe.ts

# 6. clean up
rm -rf "$TMPD"
```
