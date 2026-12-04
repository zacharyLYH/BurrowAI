import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import {
  deletePushSubscription,
  hasPushSubscription,
  savePushSubscription,
} from "../db.ts";
import { sendPush } from "../push.ts";
import {
  parseEndpointBody,
  parsePushEndpoint,
  parsePushSubscription,
  parseTestPush,
} from "../validation.ts";

export const pushRoutes = new Hono<AuthEnv>();

pushRoutes.get("/key", (c) => c.json({ key: process.env.VAPID_PUBLIC_KEY ?? "" }));

pushRoutes.get("/status", (c) => {
  const parsed = parsePushEndpoint(c.req.query("endpoint"));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  return c.json({
    subscribed: hasPushSubscription(c.get("userId"), parsed.endpoint),
  });
});

pushRoutes.post("/subscription", async (c) => {
  const parsed = parsePushSubscription(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  savePushSubscription(c.get("userId"), parsed.body);
  return c.json({ ok: true }, 201);
});

pushRoutes.delete("/subscription", async (c) => {
  const parsed = parseEndpointBody(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  // Scoped to the caller: an endpoint alone cannot unsubscribe another user.
  deletePushSubscription(c.get("userId"), parsed.body.endpoint);
  return c.body(null, 204);
});

pushRoutes.post("/test", async (c) => {
  const parsed = parseTestPush(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const { endpoint, testId = randomUUID() } = parsed.body;
  if (!hasPushSubscription(c.get("userId"), endpoint)) {
    return c.json({ error: "This device is not subscribed" }, 404);
  }
  await sendPush(
    c.get("userId"),
    { title: "BurrowAI", body: "Notifications are working.", testId },
    endpoint,
  );
  return c.json({ testId }, 202);
});
