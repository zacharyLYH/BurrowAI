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
import { sendLoginCode } from "../mailer.ts";
import { trace } from "../trace.ts";
import { parseEmail, parseVerify } from "../validation.ts";
import { digestMatches } from "../security.ts";

export const authRoutes = new Hono<AuthEnv>();

// Login and account creation share one flow. Whether the account exists stays
// hidden: both paths answer the same and only account creation happens later.
authRoutes.post("/email", async (c) => {
  const parsedEmail = parseEmail(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedEmail) return c.json({ error: parsedEmail.error }, 400);
  const { email } = parsedEmail.body;

  const loginCode = issueCode(email);
  if (loginCode) {
    trace.event("auth.code", { email });
    try {
      await sendLoginCode(email, loginCode);
    } catch {
      discardCode(email);
      return c.json({ error: "Could not send the code" }, 503);
    }
  }
  return c.json({ ok: true }, 202);
});

authRoutes.post("/verify", async (c) => {
  if (throttled(c, "verify")) return c.json({ error: "Too many attempts. Try again in a minute." }, 429);
  const parsedVerify = parseVerify(await c.req.json<unknown>().catch(() => null));
  if (
    "error" in parsedVerify ||
    !consumeCode(parsedVerify.body.email, parsedVerify.body.code)
  ) {
    penalize(c, "verify");
    return c.json({ error: "Invalid or expired code" }, 401);
  }
  const { email } = parsedVerify.body;
  const accountUser = findUserByEmail(email) ?? createAccount(email);
  issueSession(c, accountUser.id);
  trace.event("auth.verify", { email, user: accountUser.id });
  return c.json(sessionPayload(accountUser.id));
});

authRoutes.post("/refresh", (c) => {
  const presentedSession = readRefreshSession(c);
  if (!presentedSession) return rejectAuth(c);

  const refreshRecord = findRefreshToken(presentedSession.id);
  if (!refreshRecord) return rejectAuth(c);

  if (
    refreshRecord.expiresAt <= Date.now() ||
    !digestMatches(presentedSession.secret, refreshRecord.tokenHash) ||
    !issueRefresh(c, refreshRecord)
  ) {
    revokeRefreshToken(refreshRecord.id);
    return rejectAuth(c);
  }
  return c.json(sessionPayload(refreshRecord.userId));
});

authRoutes.post("/logout", (c) => {
  const presentedSession = readRefreshSession(c);
  if (presentedSession) revokeRefreshToken(presentedSession.id);
  clearAuthCookies(c);
  return c.body(null, 204);
});

authRoutes.get("/me", (c) => {
  const session = sessionPayload(c.get("userId"));
  return session ? c.json(session) : c.json({ error: "Unauthorized" }, 401);
});
