import { defineConfig, devices } from "@playwright/test";
import { MAILBOX_PORT, smtpEnv } from "./tests/mock-smtp.ts";
import { PUSH_PORT, PUSH_RELAY } from "./tests/mock-push.ts";
import { MOCK_PROVIDER_PORT } from "./tests/mock-provider.ts";
import { TTS_PORT } from "./tests/mock-tts.ts";

export default defineConfig({
  testDir: "./tests",
  // One baseline per screenshot, not one per OS. Cross-platform rendering is
  // covered by the diff budget below.
  snapshotPathTemplate: "{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}{ext}",
  // One API + one SQLite file shared by every test; specs reset the demo burrow
  // between tests, so they cannot run concurrently.
  workers: 1,
  // A rich answer streams ~600 tokens, so give each test room past 30s.
  timeout: 60_000,
  // Whole-page text antialiasing drifts between macOS and Linux; 7% absorbs
  // that while still failing on real layout regressions.
  expect: { timeout: 10_000, toHaveScreenshot: { maxDiffPixelRatio: 0.07 } },
  use: { baseURL: "http://localhost:5173", viewport: { width: 1280, height: 800 } },
  webServer: [
    {
      command: "npm run api",
      url: "http://localhost:8787/health",
      reuseExistingServer: !process.env.CI,
      // The mock provider lives on loopback, so the SSRF guard gets a dev bypass.
      env: {
        DATA_DIR: "data/test",
        APP_ORIGIN: "http://localhost:5173",
        TOKEN_PACE_MS: "20",
        RUN_TIMEOUT_MS: process.env.RUN_TIMEOUT_MS ?? "20000",
        ALLOW_PRIVATE_PROVIDERS: "1",
        TRACE_STDOUT: "0",
        LLM_TIMEOUT_MS: process.env.LLM_TIMEOUT_MS ?? "10000",
        PUSH_RELAY,
        ...smtpEnv,
      },
    },
    {
      // SMTP itself is the fake: every login code goes through our real client.
      command: "node tests/mock-smtp-server.ts",
      url: `http://127.0.0.1:${MAILBOX_PORT}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      // All specs talk to this OpenAI-compatible server; the API has no fake model.
      command: "node tests/mock-provider-server.ts",
      url: `http://127.0.0.1:${MOCK_PROVIDER_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      env: { MOCK_LATENCY_MS: "500" },
    },
    {
      // Speech is a local OpenAI-compatible endpoint; recap tests exercise it.
      command: "node tests/mock-tts-server.ts",
      url: `http://127.0.0.1:${TTS_PORT}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node tests/mock-push-server.ts",
      url: `http://127.0.0.1:${PUSH_PORT}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "npm run dev -w @burrowai/web -- --port 5173 --strictPort",
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
    },
  ],
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
