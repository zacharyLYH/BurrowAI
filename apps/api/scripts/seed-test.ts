// Dev-only: fills the local database with a feature-complete burrow plus a
// second one. Run through `make seed`, which resets first.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { NODE_STEP, uploadAssetUrl } from "@burrowai/types";
import { migrate } from "../src/migrate.ts";
import { seal } from "../src/secrets.ts";

const dataDir = process.env.DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url));
const email = process.env.LOCAL_TEST_EMAIL ?? "demo@burrowai.dev";
const userId = "user_local_test";
const now = Date.now();

const provider = {
  baseUrl: process.env.LOCAL_TEST_LLM_PROVIDER ?? "",
  model: process.env.LOCAL_TEST_LLM_MODEL ?? "",
  apiKey: process.env.LOCAL_TEST_LLM_API_KEY ?? "",
};
if (!provider.baseUrl || !provider.model || !provider.apiKey) {
  throw new Error("LOCAL_TEST_LLM_PROVIDER, LOCAL_TEST_LLM_MODEL and LOCAL_TEST_LLM_API_KEY are required");
}

const MAIN = "burrow_local_main";
const SECOND = "burrow_local_second";

// A tiny 96x96 PNG and a minimal PDF, so the attachment chips have real bytes.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAACXBIWXMAAAsTAAALEwEAmpwYAAAED0lEQVR4nO2cSU9TYRSG3bu4buRfqNGFOEUXrtXoj3DY1ESTY4I7h0gLyqBBJArulERMHBZOQKHAyjmaCCigDEY4gIltIlOPOQ0u1Bixvfe+/XrP4k2a0ITyPP3Oud/EKo9iYonBGKwy+DHoF9AEkAkQNAQbAYQHYSWIohnrAWQCBA3BRgDhQVgJomjGegCZAEFDsBFAeBBWgiiasR5AJkDQEGwEEB6ElSCKZnzrAZnm1b7EKwIoJoDwYGwEUDRiJYhMgPyrB2yqOitHbrdKfV+P3BvslxfM8iGTkc8Li7no6+dTU7mf1fWl5HBbq2ysOgP/djs9ArbUxiXR1SlvZ78KZyWvvJmdlXhXh5TXxOGgnRGwv6VJHo8M5w39b3k0PCz7W67ImhNH4dCLWgD7DP73tH8ckR311XDwkRXAWZHJpaxUp5JSVnHcBGQAAn4mNTYmGxKnbQRkQAI0+gS1u6HWSlAGJEAzNjcne69dth6QAQnQjM/NQ0ZCJJsw/yXv05nQe4IJyP4qoWd8XMpOhvd0ZAKyf46E6u6kCWBgKdJ5ws6L520EMFCCLoeEsWwR+KmIA9eboCC5gOy71ui+gCAW1jikPBweclvA1toEHCIXmPKaSncF6Ho+GiAXmMpku7sCCtlM4SLJ65kZNwXoNiIaHvuU9fFT7gnQPVw0OPYph9puuidAN9DR4Nin1PR2uyfg/uAAHBz7lDv979wT8HJ6Gg6OfYoeg3FOgC7tosGxTxn4lnZPwMTCIhwc+5SJ+QUTwCbASpDnUgnSxoUuHRzlJmyPoTGsAJuIxbAC9Ig4unSwTzl464Z7JUjP56PBcZQX4zR6Ph8NjwvMq+npwPgELkAvR6ABcoE51/nEXQF6ywUNkKO8JanRmyloiJxnHgx9CJRNKAL0WhAaJOeZME5MBy5ADzfptSA0TC7CIymhCNBsr6uSL4tLcKi8wuhn1SM1JSNAo3ey0GB5hdHjNGFxCU3A2opj0jU6CofLpXo8fSXRyw/FvFM2mE7LugBnvXABml2Xzsvo9zk4bC61K0r/E32804txXATgNfpZ9lxtCJ0DTIBGL0AMfEvD4ZfMNdV8e0L3GK4xJ0c/hV7zi0qAR7HcvwvQO1lhzhP0d+mjpj6Zof9+uABvOdvqEqFc5tAZbliTLKcEeMvZ19yYgxTEwhrqNrxTArzl6DJwPNmRO59fyGaKXrDYfCHYJeWSFOD91qx1X7a2NyV3B/rl2dRUbkKnp+80+vrp5GTuEK2+R98b5DZi5AR4JRwTQCZA0BBsBBAehJUgimasB5AJEDQEGwGEB2EliKIZ6wFkAgQNwUYA4UFYCaJoxnoAmQBBQ7ARQHgQVoIomrEeQCZA0BBsBBAehJUgimasBxBWwA+mMJQMntdrfQAAAABJRU5ErkJggg==",
  "base64",
);


const PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
    "4 0 obj<</Length 60>>stream",
    "BT /F1 18 Tf 24 120 Td (RFC 5681 - congestion control) Tj ET",
    "endstream endobj",
    "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
  ].join("\n"),
  "utf8",
);

const ROOT_MD = [
  "## What the window actually controls",
  "",
  "Congestion control keeps the pipe full without flooding it. Three signals:",
  "",
  "| Signal | Where it comes from | Reaction |",
  "| --- | --- | --- |",
  "| Loss | retransmit timeout | halve `cwnd` |",
  "| Delay | RTT inflation | slow down |",
  "| Model | measured bandwidth | pace |",
  "",
  "```python",
  "def on_ack(cwnd, mss):",
  "    return cwnd + mss  # additive increase",
  "```",
  "",
  "$$cwnd_{t+1} = cwnd_t + \\frac{MSS^2}{cwnd_t}$$",
  "",
  "```mermaid",
  "graph LR",
  "  Slow[Slow start] --> CA[Congestion avoidance]",
  "  CA -->|loss| FR[Fast recovery]",
  "  FR --> CA",
  "```",
  "",
  "> Rule of thumb: probe until something breaks, then back off.",
].join("\n");

const RTT_MD = [
  "Each ACK acknowledges two segments once the pipe is full, so the window grows",
  "by one per ACK. One RTT of ACKs **doubles** the window during slow start.",
  "",
  "- `ssthresh` is the gate",
  "- after it, growth is linear",
].join("\n");

const GAP_MD = [
  "The delay signal shows up before loss does, which is why BBR and Vegas chase it.",
  "",
  "1. measure the standing queue",
  "2. compare it to the bandwidth-delay product",
  "3. pace to the measured rate",
].join("\n");

const CUBIC_MD = [
  "CUBIC replaces the linear probe with a cubic function of time since the last loss:",
  "",
  "$$W(t) = C\\,(t - K)^3 + W_{max}$$",
  "",
  "That keeps growth fast on long fat links and gentle near the last known ceiling.",
].join("\n");

const SIGNAL_MD = "The loss signal is the least ambiguous, but it arrives late.";
const BBR_MD = "BBR models the bottleneck instead of reacting to loss. It was still streaming…";
const PENDING_MD = "## Draft\n\nMeasuring the delivery rate against the";
const DEEP_MD = "Sample the delivery rate and the minimum RTT, then multiply: `BDP = rate × min_rtt`.";
const SECOND_MD = "QUIC moves congestion control into userspace, so it can iterate faster than the kernel.";

type SeedNode = {
  id: string;
  parentId: string | null;
  title: string;
  markdown: string;
  origin: { question: string; selectedText?: string; preset?: { label: string; instruction: string } };
  sources?: { title: string; url: string }[];
  followups?: string[];
  prediction?: string;
  gap?: string;
  ctxTokens?: number;
  status: "answered" | "failed" | "stopped" | "pending";
  error?: string;
  x: number;
  y: number;
  size?: { width: number; height: number };
};

const nodes: SeedNode[] = [
  {
    id: "node_local_root",
    parentId: null,
    title: "TCP congestion control",
    markdown: ROOT_MD,
    origin: { question: "How does TCP congestion control work?" },
    sources: [
      { title: "RFC 5681", url: "https://www.rfc-editor.org/rfc/rfc5681" },
      { title: "RFC 9002", url: "https://www.rfc-editor.org/rfc/rfc9002" },
    ],
    followups: ["Why double per RTT?", "When does CUBIC win?", "Where does delay fit?"],
    ctxTokens: 4820,
    status: "answered",
    x: 0,
    y: 0,
  },
  {
    id: "node_local_rtt",
    parentId: "node_local_root",
    title: "Why double per RTT?",
    markdown: RTT_MD,
    origin: { question: "Why double per RTT?", selectedText: "One RTT of ACKs doubles the window." },
    sources: [{ title: "RFC 5681 §3.1", url: "https://www.rfc-editor.org/rfc/rfc5681#section-3.1" }],
    followups: ["What breaks the doubling?", "Where does the cap come from?"],
    ctxTokens: 5100,
    status: "answered",
    x: NODE_STEP,
    y: 0,
  },
  {
    id: "node_local_gap",
    parentId: "node_local_rtt",
    title: "Where does delay fit?",
    markdown: GAP_MD,
    origin: {
      question: "Where does delay fit?",
      preset: { label: "Go deeper", instruction: "Push one level past the current answer." },
    },
    prediction: "I expect delay to show up before loss, because queues build first.",
    gap:
      "Right — the gap is that delay alone cannot tell a standing queue from a bigger pipe. BBR compares against the measured BDP to separate the two.",
    followups: ["How is BDP measured?"],
    ctxTokens: 6200,
    status: "answered",
    x: NODE_STEP * 2,
    y: 0,
  },
  {
    id: "node_local_cubic",
    parentId: "node_local_root",
    title: "When does CUBIC win?",
    markdown: CUBIC_MD,
    origin: { question: "When does CUBIC win?" },
    followups: ["Why cubic and not linear?"],
    ctxTokens: 4900,
    status: "answered",
    x: NODE_STEP * 3,
    y: 0,
    // A resized card, so the seeded canvas shows the stored-size path.
    size: { width: 420, height: 360 },
  },
  {
    id: "node_local_signal",
    parentId: "node_local_root",
    title: "Which signal is most reliable?",
    markdown: SIGNAL_MD,
    origin: { question: "Which congestion signal is most reliable?" },
    status: "failed",
    error: "Model timed out",
    x: NODE_STEP * 4,
    y: 0,
  },
  {
    id: "node_local_bbr",
    parentId: "node_local_root",
    title: "What about BBR?",
    markdown: BBR_MD,
    origin: { question: "What about BBR?" },
    status: "stopped",
    x: NODE_STEP * 5,
    y: 0,
  },
  {
    id: "node_local_pending",
    parentId: "node_local_root",
    title: "Delivery rate over time",
    markdown: PENDING_MD,
    origin: { question: "How does the delivery rate change over time?" },
    status: "pending",
    x: NODE_STEP * 6,
    y: 0,
  },
  {
    id: "node_local_deep",
    parentId: "node_local_gap",
    title: "How is BDP measured?",
    markdown: DEEP_MD,
    origin: { question: "How is BDP measured?", selectedText: "measured bandwidth-delay product" },
    followups: ["What if the path changes?"],
    ctxTokens: 5400,
    status: "answered",
    x: NODE_STEP * 2,
    y: NODE_STEP,
  },
];


mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(join(dataDir, "burrowai.db"));
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA busy_timeout = 5000");
migrate(db);

db.exec("BEGIN");
try {
  db.prepare("DELETE FROM users WHERE id = ? OR email = ?").run(userId, email);
  db.prepare(
    `INSERT INTO users (id, email, created_at, model_base_url, model_name, model_api_key_enc)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(userId, email, now, provider.baseUrl, provider.model, Buffer.from(seal(provider.apiKey)));

  const insertBurrow = db.prepare(
    "INSERT INTO burrows (id, user_id, title, viewport, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insertBurrow.run(
    MAIN,
    userId,
    "TCP congestion control",
    JSON.stringify({ x: 60, y: 140, zoom: 0.6 }),
    now,
    now,
  );
  insertBurrow.run(
    SECOND,
    userId,
    "QUIC transport",
    JSON.stringify({ x: 0, y: 0, zoom: 1 }),
    now + 10,
    now + 10,
  );

  // The CUBIC card carries one image and one PDF, stored the way uploads are.
  const assets = [
    { id: "asset_local_png", mime: "image/png", name: "topology.png", kind: "image", bytes: PNG },
    { id: "asset_local_pdf", mime: "application/pdf", name: "rfc5681-notes.pdf", kind: "pdf", bytes: PDF },
  ];
  const attachments = assets.map((asset) =>
    uploadAssetUrl("node_local_cubic", asset.id, asset.mime, asset.name),
  );
  const insertAsset = db.prepare(
    `INSERT INTO node_assets (id, node_id, url, kind, mime, name, size, data_base64, thumb_base64, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const insertNode = db.prepare(
    `INSERT INTO nodes
       (id, burrow_id, parent_id, title, markdown, origin, sources, followups, attachments, prediction, gap,
        ctx_tokens, status, error, position_x, position_y, width, height, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const node of nodes) {
    insertNode.run(
      node.id,
      MAIN,
      node.parentId,
      node.title,
      node.markdown,
      JSON.stringify(node.origin),
      JSON.stringify(node.sources ?? []),
      JSON.stringify(node.followups ?? []),
      JSON.stringify(node.id === "node_local_cubic" ? attachments : []),
      node.prediction ?? null,
      node.gap ?? null,
      node.ctxTokens ?? null,
      node.status,
      node.error ?? "",
      node.x,
      node.y,
      node.size?.width ?? null,
      node.size?.height ?? null,
      now,
      now,
    );
  }

  insertNode.run(
    "node_local_quic",
    SECOND,
    null,
    "QUIC congestion control",
    SECOND_MD,
    JSON.stringify({ question: "How does QUIC do congestion control?" }),
    JSON.stringify([]),
    JSON.stringify(["Why userspace?"]),
    JSON.stringify([]),
    null,
    null,
    3200,
    "answered",
    "",
    0,
    0,
    null,
    null,
    now + 10,
    now + 10,
  );

  // Assets land after their node exists, so the foreign key holds.
  assets.forEach((asset, index) => {
    insertAsset.run(
      asset.id,
      "node_local_cubic",
      attachments[index],
      asset.kind,
      asset.mime,
      asset.name,
      asset.bytes.byteLength,
      asset.bytes.toString("base64"),
      asset.kind === "image" ? asset.bytes.toString("base64") : null,
      now,
    );
  });

  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}

db.close();
console.log(`seeded ${email}: ${nodes.length + 1} cards across 2 burrows in ${dataDir}`);

