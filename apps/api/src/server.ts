import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { guard, type AuthEnv } from "./auth.ts";
import { log } from "./log.ts";
import { ask } from "./routes/ask.ts";
import { authRoutes } from "./routes/auth.ts";
import { burrowRoutes } from "./routes/burrows.ts";
import { nodeRoutes } from "./routes/nodes.ts";
import { pushRoutes } from "./routes/push.ts";
import { settingsRoutes } from "./routes/settings.ts";

export const app = new Hono<AuthEnv>();

// One line per request: what was called, by whom, and how long it took.
app.use("*", async (c, next) => {
  const started = Date.now();
  await next();
  log("http", {
    email: c.get("email"),
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    ms: Date.now() - started,
  });
});

app.use("*", guard);
app.get("/health", (c) => c.text("ok"));
app.route("/auth", authRoutes);
app.route("/burrows", burrowRoutes);
app.route("/settings", settingsRoutes);
app.route("/nodes", nodeRoutes);
app.route("/push", pushRoutes);
app.post("/ask", ask);

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: app.fetch, port }, () => console.log(`api on http://localhost:${port}`));
}
