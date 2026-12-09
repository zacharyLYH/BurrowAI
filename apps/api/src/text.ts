// Shared primitives for untrusted text and JSON. Checkers and builders use one
// rule each, so a word or an object is counted the same way everywhere.

export const wordCount = (text: unknown) =>
  typeof text === "string" ? (text.match(/\S+/g)?.length ?? 0) : 0;

// How a body is paced onto the wire: one chunk per word plus its trailing space.
export const streamTokensOf = (text: string) => text.match(/\S+\s*/g) ?? [];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// One message for a failure the user will read, from any catch site.
export const failureReason = (error: unknown) =>
  error instanceof Error ? error.message : "Failed";
