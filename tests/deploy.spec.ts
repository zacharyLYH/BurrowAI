import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

test("the production CSP allows tldraw assets", () => {
  const config = readFileSync(fileURLToPath(new URL("../deploy/nginx.conf", import.meta.url)), "utf8");
  const csp = config.match(/Content-Security-Policy\s+"([^"]+)"/)?.[1];
  if (!csp) throw new Error("no CSP");
  for (const directive of ["img-src", "font-src", "connect-src"]) {
    const sources = csp.match(new RegExp(`${directive}\\s+([^;]+)`))?.[1] ?? "";
    expect(sources, directive).toContain("https://cdn.tldraw.com");
  }
});
