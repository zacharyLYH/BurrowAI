import { existsSync } from "node:fs";

// Docker captures stdout, so a container gets JSON lines; a terminal gets the
// same fields on one scannable line. LOG_FORMAT overrides the guess.
const json =
  process.env.LOG_FORMAT === "json" ||
  (process.env.LOG_FORMAT !== "text" && existsSync("/.dockerenv"));

type LogFields = Record<string, unknown>;

// Who the line is about comes first, so one email or burrow greps cleanly.
const TAGS = ["email", "burrow", "node"];

const rank = (key: string) => {
  const at = TAGS.indexOf(key);
  return at === -1 ? TAGS.length : at;
};

const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

const line = (fields: LogFields) =>
  Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${key}=${show(value)}`)
    .join(" ");

export function log(event: string, fields: LogFields = {}) {
  const at = new Date().toISOString();
  const ordered = Object.entries(fields).sort(([a], [b]) => rank(a) - rank(b));
  if (json) console.log(JSON.stringify({ at, event, ...Object.fromEntries(ordered) }));
  else console.log(`${at.slice(11, 23)} ${event} ${line(Object.fromEntries(ordered))}`.trimEnd());
}

// One line whether the step worked or failed, always with how long it took.
export async function step<T>(event: string, fields: LogFields, run: () => Promise<T>) {
  const started = Date.now();
  try {
    const stepResult = await run();
    log(event, { ...fields, ms: Date.now() - started });
    return stepResult;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`${event}.failed`, { ...fields, ms: Date.now() - started, error: reason });
    throw error;
  }
}
