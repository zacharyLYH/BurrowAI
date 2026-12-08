export type NodeStatus = "pending" | "answered" | "stopped" | "failed";

export type Source = { title: string; url: string };

export type AssetKind = "image" | "pdf";

export type NodeAsset = {
  id: string;
  nodeId: string;
  url: string;
  kind: AssetKind;
  mime: string;
  name: string;
  size: number;
  createdAt: number;
};

export type Preset = { label: string; instruction: string };

export type UserSettings = {
  theme: "light" | "dark";
  readingSize: number;
  presets: { selection?: Preset[]; followUp?: Preset[]; link: boolean };
};

// A settings write may name any subset; `link` is optional because leaving it
// out means "keep the stored value".
export type SettingsPatch = Partial<Omit<UserSettings, "presets">> & {
  presets?: Partial<UserSettings["presets"]>;
};

export type ProviderSummary = { configured: boolean; baseUrl: string; model: string };

export type Origin = {
  question: string;
  selectedText?: string;
  preset?: Preset;
};

// React Flow flow coordinates: top-left of the card, independent of pan and zoom.
export type Coords = { x: number; y: number };
export type Viewport = Coords & { zoom: number };
// A resized card; absent means the card keeps its default width and content height.
export type Size = { width: number; height: number };

// Shared contract constants: the API validates with these, the UI mirrors them.
export const TITLE_MAX = 80;
export const READING_MIN = 0.8;
export const READING_MAX = 1.4;
export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

export type Burrow = {
  id: string;
  userId: string;
  title: string;
  viewport: Viewport;
  createdAt: number;
  updatedAt: number;
};

export type Node = {
  id: string;
  burrowId: string;
  parentId: string | null;
  title: string;
  markdown: string;
  origin: Origin;
  sources: Source[];
  followups: string[];
  attachments: string[];
  prediction?: string;
  gap?: string;
  // Provider-reported lineage size; absent when the provider sends no usage block.
  ctxTokens?: number;
  status: NodeStatus;
  error: string;
  pinned?: boolean;
  position: Coords;
  size?: Size;
  createdAt: number;
  updatedAt: number;
};

export type Meta = {
  title: string;
  sources: Source[];
  followups: string[];
  attachments: string[];
  ctxTokens?: number;
};

export type PushSubscription = { endpoint: string; p256dh: string; auth: string };

export type PushPayload = {
  title: string;
  body: string;
  burrowId?: string;
  nodeId?: string;
  testId?: string;
  kind?: "completion" | "failure";
};

export type Event = { nodeId: string } & (
  | { type: "node.pending"; node: Node }
  | ({ type: "node.meta"; burrowTitle?: string } & Meta)
  | { type: "node.progress"; line: string }
  | { type: "node.token"; text: string }
  | { type: "node.gap.token"; text: string }
  | { type: "node.done"; node: Node }
  | { type: "node.error"; node: Node }
);
