import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LandingGate } from "./landing-gate.tsx";
import "./index.css";
import { registerPwa } from "./lib/push";

const root = createRoot(document.getElementById("root")!);

// Two entries: the public page pays for the public page only. The workspace
// chunk (React Flow, cards, editors) is fetched when a route actually needs it.
if (window.location.pathname === "/") {
  root.render(
    <StrictMode>
      <LandingGate />
    </StrictMode>,
  );
} else {
  void import("./app-entry.tsx").then(({ mountApp }) => mountApp(root));
}

// Offline and push are background features. Register after load so the service
// worker install never competes with the first paint.
window.addEventListener("load", () => registerPwa(), { once: true });
