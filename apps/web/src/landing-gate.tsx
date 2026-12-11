import { useEffect, useState } from "react";
import { Landing } from "@/components/landing";
import { apiFetch } from "@/lib/api";

// The public page is its own entry. It never imports the workspace, React Flow,
// or the editor bundle, so the landing paints with a fraction of the JavaScript.
export function LandingGate() {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let stillMounted = true;
    const checkAccount = () => {
      void apiFetch("/api/auth/me")
        .then((accountResponse) => {
          if (stillMounted && accountResponse.ok) setSignedIn(true);
        })
        .catch(() => undefined);
    };
    // The CTA label is the only thing this controls, so wait for the page to
    // finish loading instead of competing with the first paint.
    if (document.readyState === "complete") checkAccount();
    else window.addEventListener("load", checkAccount, { once: true });
    return () => {
      stillMounted = false;
      window.removeEventListener("load", checkAccount);
    };
  }, []);

  return <Landing signedIn={signedIn} />;
}
