import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { pathToFileURL } from "node:url";
import { requireSession, type AuthEnv } from "./auth.ts";
import { ask } from "./routes/ask.ts";
import { authRoutes } from "./routes/auth.ts";
import { burrowRoutes } from "./routes/burrows.ts";
import { nodeRoutes } from "./routes/nodes.ts";
import { pushRoutes } from "./routes/push.ts";
import { recapRoutes } from "./routes/recaps.ts";
import { resumeRecaps } from "./recap.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { startTraceMaintenance, trace } from "./trace.ts";

export const app = new Hono<AuthEnv>();

app.use("*", requireSession);
// One trace per request: method, route, caller, status, and duration.
app.use("*", async (c, next) => {
  await trace.run(
    {
      name: "request",
      trigger: "request",
      email: c.get("email"),
      attrs: { method: c.req.method, path: c.req.path },
    },
    async (run) => {
      await next();
      run.set({ httpStatus: c.res.status });
    },
  );
});
app.get("/health", (c) => c.text("ok"));
app.route("/auth", authRoutes);
app.route("/burrows", burrowRoutes);
// Recap paths are deeper than /burrows/:id, so neither router shadows the other.
app.route("/burrows", recapRoutes);
app.route("/settings", settingsRoutes);
app.route("/nodes", nodeRoutes);
app.route("/push", pushRoutes);
app.post("/ask", ask);

// One place turns a thrown error into the same JSON shape the routes use. The
// client gets a generic message; the trace captures the detail.
app.onError((_error, c) => c.json({ error: "Something went wrong. Try again." }, 500));

// An unmatched path answers like every other not-found, not with plain text.
app.notFound((c) => c.json({ error: "not found" }, 404));

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  startTraceMaintenance();
  // Recoveries from the last process: unfinished recaps and half-written audio.
  resumeRecaps();
  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: app.fetch, port }, () => console.log(`api on http://localhost:${port}`));
}
