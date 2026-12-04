import { Hono } from "hono";
import {
  clearAuthCookies,
  issueRefresh,
  issueSession,
  penalize,
  readRefreshSession,
  rejectAuth,
  sessionPayload,
  throttled,
  type AuthEnv,
} from "../auth.ts";
import {
  createAccount,
  findRefreshToken,
  findUserByEmail,
  revokeRefreshToken,
} from "../db.ts";
import { consumeCode, discardCode, issueCode } from "../login-codes.ts";
import { log } from "../log.ts";
import { sendLoginCode } from "../mailer.ts";
import { parseEmail, parseVerify } from "../validation.ts";
import { digestMatches } from "../security.ts";

export const authRoutes = new Hono<AuthEnv>();

// Login and account creation share one flow. Whether the account exists stays
// hidden: both paths answer the same and only account creation happens later.
authRoutes.post("/email", async (c) => {
  const parsed = parseEmail(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const { email } = parsed.body;

  const code = issueCode(email);
  if (code) {
    log("auth.code", { email });
    try {
      await sendLoginCode(email, code);
    } catch {
      discardCode(email);
      return c.json({ error: "Could not send the code" }, 503);
    }
  }
  return c.json({ ok: true }, 202);
});

authRoutes.post("/verify", async (c) => {
  if (throttled(c, "verify")) return c.json({ error: "Too many attempts" }, 429);
  const parsed = parseVerify(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed || !consumeCode(parsed.body.email, parsed.body.code)) {
    penalize(c, "verify");
    return c.json({ error: "Invalid or expired code" }, 401);
  }
  const { email } = parsed.body;
  const user = findUserByEmail(email) ?? createAccount(email);
  issueSession(c, user.id);
  log("auth.verify", { email, user: user.id });
  return c.json(sessionPayload(user.id));
});

authRoutes.post("/refresh", (c) => {
  const session = readRefreshSession(c);
  if (!session) return rejectAuth(c);

  const record = findRefreshToken(session.id);
  if (!record) return rejectAuth(c);

  if (
    record.expiresAt <= Date.now() ||
    !digestMatches(session.secret, record.tokenHash) ||
    !issueRefresh(c, record)
  ) {
    revokeRefreshToken(record.id);
    return rejectAuth(c);
  }
  return c.json(sessionPayload(record.userId));
});

authRoutes.post("/logout", (c) => {
  const session = readRefreshSession(c);
  if (session) revokeRefreshToken(session.id);
  clearAuthCookies(c);
  return c.body(null, 204);
});

authRoutes.get("/me", (c) => {
  const session = sessionPayload(c.get("userId"));
  return session ? c.json(session) : c.json({ error: "Unauthorized" }, 401);
});
