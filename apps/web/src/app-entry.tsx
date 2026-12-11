import { StrictMode } from "react";
import type { Root } from "react-dom/client";
import { AuthGate } from "./app.tsx";

// The workspace is a lazy route: nothing here loads on the public landing page.
export function mountApp(root: Root) {
  root.render(
    <StrictMode>
      <AuthGate />
    </StrictMode>,
  );
}
