const AUTH_EXPIRED = "burrowai:auth-expired";

let sessionRefresh: Promise<boolean> | null = null;

const notifyAuthExpired = () => window.dispatchEvent(new Event(AUTH_EXPIRED));

export const onAuthExpired = (authExpiredListener: () => void) => {
  window.addEventListener(AUTH_EXPIRED, authExpiredListener);
  return () => window.removeEventListener(AUTH_EXPIRED, authExpiredListener);
};

// One shape for a failure the user will read.
export const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Something went wrong.";

// A rejected request explains itself in the body; the status alone hides why.
export const serverErrorMessage = async (failedResponse: Response) =>
  ((await failedResponse.json().catch(() => ({}))) as { error?: string }).error ||
  `Request failed (HTTP ${failedResponse.status}).`;

async function refreshSession() {
  sessionRefresh ??= fetch("/api/auth/refresh", { method: "POST" })
    .then((refreshResponse) => refreshResponse.ok)
    .catch(() => false)
    .finally(() => {
      sessionRefresh = null;
    });
  return sessionRefresh;
}

// Access cookies are short-lived. Retry once after a refresh; the auth
// middleware rejects before any route handler runs, so a retry cannot duplicate
// a mutation.
export async function apiFetch(
  requestInput: RequestInfo | URL,
  requestInit?: RequestInit,
  shouldRetry = true,
) {
  const apiResponse = await fetch(requestInput, requestInit);
  if (apiResponse.status !== 401 || !shouldRetry) return apiResponse;
  if (!(await refreshSession())) {
    notifyAuthExpired();
    return apiResponse;
  }
  return apiFetch(requestInput, requestInit, false);
}

export function apiJson(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  requestBody?: unknown,
) {
  return apiFetch(`/api${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
  });
}

export type Session = {
  user: { id: string; email: string };
  burrowId: string;
};
