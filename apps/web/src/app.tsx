import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { AuthScreen } from "@/components/auth-screen";
import { LoadFailureNotice, Notice } from "@/components/notice";
import { apiFetch, onAuthExpired, type Session } from "@/lib/api";
import { removePush } from "@/lib/push";

// Sign-in is public too. The workspace and its canvas load only after a session
// exists, so the auth screen never pays for React Flow or the editors.
const App = lazy(() => import("./workspace.tsx").then(({ App }) => ({ default: App })));

const readLocationPath = () => window.location.pathname;

// The account check is the gate's one async dependency: a 401 is signed out, a
// failed read is unknown, and only the auth server may decide between them.
function useAccountSession() {
  const [accountSession, setAccountSession] = useState<Session | null>();
  const [accountCheckAttempt, setAccountCheckAttempt] = useState(0);
  const [isAccountCheckFailed, setIsAccountCheckFailed] = useState(false);

  useEffect(() => {
    let stillMounted = true;
    const unsubscribeAuthExpired = onAuthExpired(() => {
      void removePush();
      // Rare path: keep the settings store out of the sign-in entry chunk.
      void import("@/lib/settings").then(({ resetSettings }) => resetSettings());
      if (stillMounted) setAccountSession(null);
    });
    setIsAccountCheckFailed(false);
    void apiFetch("/api/auth/me")
      .then(async (accountResponse) => {
        if (!stillMounted) return;
        if (accountResponse.status === 401) {
          setAccountSession(null);
          return;
        }
        if (!accountResponse.ok) throw new Error(`HTTP ${accountResponse.status}`);
        setAccountSession((await accountResponse.json()) as Session);
      })
      .catch(() => stillMounted && setIsAccountCheckFailed(true));
    return () => {
      stillMounted = false;
      unsubscribeAuthExpired();
    };
  }, [accountCheckAttempt]);

  return {
    accountSession,
    setAccountSession,
    isAccountCheckFailed,
    retryAccountCheck: () => setAccountCheckAttempt((attempt) => attempt + 1),
  };
}

export function AuthGate() {
  const { accountSession, setAccountSession, isAccountCheckFailed, retryAccountCheck } =
    useAccountSession();
  const [signInNotice, setSignInNotice] = useState("");
  const [currentPath, setCurrentPath] = useState(readLocationPath);
  const [signInQueryString] = useState(() => window.location.search);

  const goToPath = useCallback((pathWithQuery: string) => {
    const targetUrl = new URL(pathWithQuery, window.location.origin);
    if (
      window.location.pathname + window.location.search !==
      targetUrl.pathname + targetUrl.search
    ) {
      window.history.pushState({}, "", targetUrl.pathname + targetUrl.search);
    }
    setCurrentPath(targetUrl.pathname);
  }, []);

  useEffect(() => {
    const syncPathFromHistory = () => setCurrentPath(readLocationPath());
    window.addEventListener("popstate", syncPathFromHistory);
    return () => window.removeEventListener("popstate", syncPathFromHistory);
  }, []);

  // Signed-out visitors go to sign in; a signed-in visitor on sign-in goes to
  // the workspace.
  useEffect(() => {
    if (accountSession === undefined) return;
    if (accountSession && currentPath === "/sign-in") goToPath("/app");
    if (!accountSession && currentPath !== "/sign-in") goToPath("/sign-in");
  }, [accountSession, currentPath, goToPath]);

  if (isAccountCheckFailed && accountSession === undefined) {
    return (
      <LoadFailureNotice
        failureMessage="Couldn't check your account."
        onRetryLoad={retryAccountCheck}
      />
    );
  }
  if (accountSession === undefined) return <Notice>Loading account…</Notice>;
  if (accountSession === null) {
    return (
      <AuthScreen
        notice={signInNotice}
        onSession={(signedInSession) => {
          void removePush();
          setSignInNotice("");
          setAccountSession(signedInSession);
          goToPath(`/app${signInQueryString}`);
        }}
      />
    );
  }
  if (currentPath === "/sign-in") return <Notice>Opening your burrows…</Notice>;

  return (
    <Suspense fallback={<Notice>Opening your burrows…</Notice>}>
      <App
        session={accountSession}
        onSignOut={(noticeMessage = "") => {
          // Delete the server row before logout clears the cookie.
          void removePush().finally(() => fetch("/api/auth/logout", { method: "POST" }));
          void import("@/lib/settings").then(({ resetSettings }) => resetSettings());
          setSignInNotice(noticeMessage);
          setAccountSession(null);
          goToPath("/sign-in");
        }}
      />
    </Suspense>
  );
}
