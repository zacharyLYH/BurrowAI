import {
  READING_MAX,
  READING_MIN,
  TITLE_MAX,
  type Coords,
  type Origin,
  type Preset,
  type PushSubscription,
  type SettingsPatch,
  type Size,
  type Viewport,
} from "@burrowai/types";

export const trimmedText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isString = (value: unknown) => typeof value === "string";

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

// Request JSON is untrusted: check the one shape the agent reads, so a bad client
// gets a 400 instead of a crash in the handler.
export const isOrigin = (value: unknown): value is Origin =>
  isRecord(value) &&
  isString(value.question) &&
  (value.selectedText === undefined || isString(value.selectedText)) &&
  (value.preset === undefined ||
    (isRecord(value.preset) && isString(value.preset.label) && isString(value.preset.instruction)));

export const isCoords = (value: unknown): value is Coords => {
  if (!isRecord(value)) return false;
  const { x, y } = value;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
};

// A card size: both sides positive, so a resize can never collapse a card.
export const isSize = (value: unknown): value is Size => {
  if (!isRecord(value)) return false;
  const { width, height } = value;
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  );
};

export const isViewport = (value: unknown): value is Viewport =>
  isCoords(value) && Number.isFinite((value as Viewport).zoom) && (value as Viewport).zoom > 0;

// One title rule for burrows and cards: trimmed, 1–TITLE_MAX characters.
export const validTitle = (title: string) => title.length >= 1 && title.length <= TITLE_MAX;
export const TITLE_ERROR = `Title must be 1–${TITLE_MAX} characters`;

export type AskBody = {
  nodeId?: string;
  parentId?: string | null;
  burrowId?: string;
  origin?: Origin;
  prediction?: string;
};

// The ask payload is checked before the handler touches the database. A retry
// names `nodeId` and may omit origin; a new card must name origin, and a new
// root must name its burrow. Everything else is inheritance.
export const parseAsk = (value: unknown): { body: AskBody } | { error: string } => {
  if (!isRecord(value)) return { error: "invalid ask" };
  const body: AskBody = {};
  const { nodeId, parentId, burrowId, origin, prediction } = value;

  if (nodeId !== undefined) {
    if (!nonEmpty(nodeId)) return { error: "nodeId must be a string" };
    body.nodeId = nodeId;
  }
  if (parentId !== undefined) {
    if (parentId !== null && !nonEmpty(parentId)) {
      return { error: "parentId must be a string or null" };
    }
    body.parentId = parentId;
  }
  if (burrowId !== undefined) {
    if (!nonEmpty(burrowId)) return { error: "burrowId must be a string" };
    body.burrowId = burrowId;
  }
  if (prediction !== undefined) {
    if (typeof prediction !== "string") return { error: "prediction must be a string" };
    body.prediction = prediction;
  }

  const retry = body.nodeId !== undefined;
  if (origin !== undefined) {
    if (!isOrigin(origin)) return { error: "origin invalid" };
    if (!retry && !origin.question.trim() && !origin.preset?.instruction.trim()) {
      return { error: "ask required" };
    }
    body.origin = origin;
  } else if (!retry) {
    return { error: "origin required" };
  }
  if (!retry && body.parentId === undefined && body.burrowId === undefined) {
    return { error: "burrow required" };
  }
  return { body };
};

export type BurrowCreate = { title: string };
export type BurrowPatch = { title?: string; viewport?: Viewport };

export const parseBurrowCreate = (
  value: unknown,
): { body: BurrowCreate } | { error: string } => {
  if (!isRecord(value)) return { error: "invalid burrow" };
  const title = trimmedText(value.title);
  if (!validTitle(title)) return { error: TITLE_ERROR };
  return { body: { title } };
};

export const parseBurrowPatch = (value: unknown): { body: BurrowPatch } | { error: string } => {
  if (!isRecord(value)) return { error: "invalid burrow" };
  const body: BurrowPatch = {};
  if (value.title !== undefined) {
    const title = trimmedText(value.title);
    if (!validTitle(title)) return { error: TITLE_ERROR };
    body.title = title;
  }
  if (value.viewport !== undefined) {
    if (!isViewport(value.viewport)) return { error: "bad viewport" };
    body.viewport = value.viewport;
  }
  if (body.title === undefined && body.viewport === undefined) {
    return { error: "nothing to patch" };
  }
  return { body };
};

export type NodePatch = { title?: string; position?: Coords; size?: Size; pinned?: boolean };

export const parseNodePatch = (value: unknown): { body: NodePatch } | { error: string } => {
  if (!isRecord(value)) return { error: "invalid patch" };
  const body: NodePatch = {};
  if (value.title !== undefined) {
    const title = trimmedText(value.title);
    if (!validTitle(title)) return { error: TITLE_ERROR };
    body.title = title;
  }
  if (value.position !== undefined) {
    if (!isCoords(value.position)) return { error: "bad position" };
    body.position = { x: value.position.x, y: value.position.y };
  }
  if (value.size !== undefined) {
    if (!isSize(value.size)) return { error: "bad size" };
    const width = Math.round(value.size.width);
    const height = Math.round(value.size.height);
    if (width < 1 || height < 1) return { error: "bad size" };
    body.size = { width, height };
  }
  if (value.pinned !== undefined) {
    if (typeof value.pinned !== "boolean") return { error: "bad pinned" };
    body.pinned = value.pinned;
  }
  if (Object.keys(body).length === 0) return { error: "nothing to patch" };
  return { body };
};

// A downloaded source is an absolute URL; an upload points at our own route.
export const parseAssetUrl = (value: unknown): { url: string } | { error: string } => {
  const url = trimmedText(value);
  if (!url) return { error: "url required" };
  if (url.length > 4096) return { error: "url is too long" };
  if (url.startsWith("/api/nodes/")) return { url };
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return { url };
  } catch {
    // Fall through to the shared error.
  }
  return { error: "bad url" };
};

const isPreset = (value: unknown): value is Preset =>
  isRecord(value) &&
  nonEmpty(value.label) &&
  nonEmpty(value.instruction);

const isPresetList = (value: unknown): value is Preset[] =>
  Array.isArray(value) && value.every(isPreset);

export const parseSettingsPatch = (
  value: unknown,
): { body: SettingsPatch } | { error: string } => {
  if (!isRecord(value)) return { error: "settings required" };
  const body: SettingsPatch = {};

  if (value.theme !== undefined) {
    if (value.theme !== "light" && value.theme !== "dark") return { error: "bad theme" };
    body.theme = value.theme;
  }
  if (value.readingSize !== undefined) {
    const size = value.readingSize;
    if (
      typeof size !== "number" ||
      !Number.isFinite(size) ||
      size < READING_MIN ||
      size > READING_MAX
    ) {
      return { error: `readingSize must be ${READING_MIN}–${READING_MAX}` };
    }
    body.readingSize = size;
  }
  if (value.presets !== undefined) {
    if (!isRecord(value.presets)) return { error: "bad presets" };
    const presets: NonNullable<SettingsPatch["presets"]> = {};
    if (value.presets.link !== undefined) {
      if (typeof value.presets.link !== "boolean") return { error: "bad presets" };
      presets.link = value.presets.link;
    }
    if (value.presets.selection !== undefined) {
      if (!isPresetList(value.presets.selection)) return { error: "bad presets" };
      presets.selection = value.presets.selection;
    }
    if (value.presets.followUp !== undefined) {
      if (!isPresetList(value.presets.followUp)) return { error: "bad presets" };
      presets.followUp = value.presets.followUp;
    }
    if (Object.keys(presets).length === 0) return { error: "nothing to patch" };
    body.presets = presets;
  }
  if (Object.keys(body).length === 0) return { error: "nothing to patch" };
  return { body };
};

export type ProviderInput = { baseUrl: string; model: string; apiKey?: string };

export const parseProvider = (value: unknown): { body: ProviderInput } | { error: string } => {
  if (!isRecord(value)) return { error: "invalid provider" };
  const rawUrl = trimmedText(value.baseUrl);
  const model = trimmedText(value.model);
  const apiKey = trimmedText(value.apiKey);
  if (rawUrl.length > 2048) return { error: "baseUrl is too long" };
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { error: "Base URL must use http or https" };
    }
  } catch {
    return { error: "Enter a valid base URL" };
  }
  if (!model) return { error: "model is required" };
  if (model.length > 200) return { error: "model is too long" };
  if (apiKey.length > 4096) return { error: "apiKey is too long" };
  // Accept a pasted endpoint URL as the base: the request builders append their
  // own path, so keeping /chat/completions or /audio/speech would double it.
  const baseUrl = rawUrl
    .replace(/\/+$/, "")
    .replace(/\/(?:chat\/completions|audio\/speech)$/, "")
    .replace(/\/+$/, "");
  return { body: { baseUrl, model, ...(apiKey ? { apiKey } : {}) } };
};

export const parsePushEndpoint = (
  value: unknown,
): { endpoint: string } | { error: string } => {
  const endpoint = trimmedText(value);
  if (!endpoint) return { error: "endpoint required" };
  if (endpoint.length > 2048) return { error: "endpoint is too long" };
  try {
    if (new URL(endpoint).protocol !== "https:") return { error: "endpoint must use https" };
  } catch {
    return { error: "invalid endpoint" };
  }
  return { endpoint };
};

export const parseEndpointBody = (
  value: unknown,
): { body: { endpoint: string } } | { error: string } => {
  if (!isRecord(value)) return { error: "endpoint required" };
  const endpoint = parsePushEndpoint(value.endpoint);
  if ("error" in endpoint) return { error: endpoint.error };
  return { body: { endpoint: endpoint.endpoint } };
};

export const parsePushSubscription = (
  value: unknown,
): { body: PushSubscription } | { error: string } => {
  if (!isRecord(value)) return { error: "Invalid subscription" };
  const endpoint = parsePushEndpoint(value.endpoint);
  if ("error" in endpoint) return { error: "Invalid subscription" };
  const p256dh = trimmedText(value.p256dh);
  const auth = trimmedText(value.auth);
  if (!p256dh || p256dh.length > 1024 || !auth || auth.length > 1024) {
    return { error: "Invalid subscription" };
  }
  return { body: { endpoint: endpoint.endpoint, p256dh, auth } };
};

export const parseTestPush = (
  value: unknown,
): { body: { endpoint: string; testId?: string } } | { error: string } => {
  if (!isRecord(value)) return { error: "endpoint required" };
  const endpoint = parsePushEndpoint(value.endpoint);
  if ("error" in endpoint) return { error: endpoint.error };
  if (value.testId !== undefined && typeof value.testId !== "string") {
    return { error: "testId must be a string" };
  }
  return {
    body: {
      endpoint: endpoint.endpoint,
      ...(value.testId ? { testId: value.testId } : {}),
    },
  };
};

const normalizeEmail = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

const validEmail = (email: string) =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export const parseEmail = (value: unknown): { body: { email: string } } | { error: string } => {
  const email = normalizeEmail(isRecord(value) ? value.email : undefined);
  if (!validEmail(email)) return { error: "Enter a valid email address" };
  return { body: { email } };
};

export const parseVerify = (
  value: unknown,
): { body: { email: string; code: string } } | { error: string } => {
  const email = normalizeEmail(isRecord(value) ? value.email : undefined);
  const code = isRecord(value) && typeof value.code === "string" ? value.code.trim() : "";
  if (!validEmail(email) || !/^\d{6}$/.test(code)) {
    return { error: "Invalid or expired code" };
  }
  return { body: { email, code } };
};
