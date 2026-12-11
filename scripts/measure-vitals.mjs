import { chromium } from "@playwright/test";

const URL = process.env.VITALS_URL ?? "http://localhost:4173/";

const init = () => {
  window.__vitals = {
    lcp: 0,
    lcpElement: "",
    cls: 0,
    fcp: 0,
    longTasks: [],
    events: [],
    shifts: [],
  };
  let sessionValue = 0;
  let sessionStart = 0;
  let lastEntry = 0;
  let maxCls = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.startTime > window.__vitals.lcp) {
        window.__vitals.lcp = entry.startTime;
        const el = entry.element;
        window.__vitals.lcpElement = el
          ? `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} ${String(el.textContent ?? "").trim().slice(0, 40)}`.trim()
          : entry.url ?? "";
      }
    }
  }).observe({ type: "largest-contentful-paint", buffered: true });

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.__vitals.shifts.push({
        start: entry.startTime,
        value: entry.value,
        hadRecentInput: entry.hadRecentInput,
        sources: (entry.sources ?? []).map((source) => ({
          node: source.node?.tagName ?? "",
          previous: source.previousRect
            ? `${Math.round(source.previousRect.x)},${Math.round(source.previousRect.y)} ${Math.round(source.previousRect.width)}x${Math.round(source.previousRect.height)}`
            : "",
          current: source.currentRect
            ? `${Math.round(source.currentRect.x)},${Math.round(source.currentRect.y)} ${Math.round(source.currentRect.width)}x${Math.round(source.currentRect.height)}`
            : "",
        })),
      });
      if (entry.hadRecentInput) continue;
      if (entry.startTime - sessionStart > 1000 || entry.startTime - lastEntry > 5000) {
        sessionValue = 0;
        sessionStart = entry.startTime;
      }
      sessionValue += entry.value;
      lastEntry = entry.startTime;
      maxCls = Math.max(maxCls, sessionValue);
      window.__vitals.cls = maxCls;
    }
  }).observe({ type: "layout-shift", buffered: true });

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.name === "first-contentful-paint") window.__vitals.fcp = entry.startTime;
    }
  }).observe({ type: "paint", buffered: true });

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.__vitals.longTasks.push({ start: entry.startTime, duration: entry.duration });
    }
  }).observe({ type: "longtask", buffered: true });

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.__vitals.events.push({
        name: entry.name,
        start: entry.startTime,
        duration: entry.duration,
        interactionId: entry.interactionId ?? 0,
      });
    }
  }).observe({ type: "event", buffered: true, durationThreshold: 16 });
};

const measure = async (browser, label, { width, height, mobile, throttle }) => {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: mobile ? 3 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    userAgent: mobile
      ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
      : undefined,
  });
  await context.addInitScript(init);
  const page = await context.newPage();
  // `vite preview` has no API proxy; answer the account probe so the auth
  // screen (not the failed-account notice) is what gets measured.
  await page.route("**/api/**", (route) => {
    const isAccountProbe = route.request().url().endsWith("/api/auth/me");
    return route.fulfill({
      status: isAccountProbe ? 401 : 404,
      contentType: "application/json",
      body: "{}",
    });
  });
  const cdp = await context.newCDPSession(page);
  if (throttle) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  } else {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }

  const start = Date.now();
  await page.goto(URL, { waitUntil: "load" });
  // Let LCP settle and late resources finish.
  await page.waitForTimeout(4000);

  // A few real pointer interactions (non-navigating targets).
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(width / 2, height / 2);
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(500);

  const vitals = await page.evaluate(() => {
    const shifts = window.__vitals.shifts;
    const resources = performance.getEntriesByType("resource").map((r) => ({
      name: r.name,
      type: r.initiatorType,
      bytes: r.transferSize,
      duration: r.duration,
    }));
    const byExt = {};
    for (const r of resources) {
      const ext = (r.name.split("?")[0].split(".").pop() ?? "other").toLowerCase();
      byExt[ext] = (byExt[ext] ?? 0) + r.bytes;
    }
    // INP approximation: max event duration, grouped by interaction id.
    const groups = new Map();
    for (const e of window.__vitals.events) {
      const key = e.interactionId || `solo-${e.start}`;
      groups.set(key, Math.max(groups.get(key) ?? 0, e.duration));
    }
    const inp = Math.max(0, ...groups.values());
    return {
      ...window.__vitals,
      inp,
      shifts,
      longTaskTotal: window.__vitals.longTasks.reduce((sum, t) => sum + t.duration, 0),
      resources,
      byExt,
      totalBytes: resources.reduce((sum, r) => sum + r.bytes, 0),
      domContentLoaded:
        performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd ?? 0,
      loadEvent: performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0,
    };
  });
  const wall = Date.now() - start;

  console.log(`\n=== ${label} ===`);
  console.log(
    JSON.stringify(
      {
        fcp: Math.round(vitals.fcp),
        lcp: Math.round(vitals.lcp),
        lcpElement: vitals.lcpElement,
        cls: Number(vitals.cls.toFixed(4)),
        clsSources: vitals.shifts.filter((s) => !s.hadRecentInput),
        inp: Math.round(vitals.inp),
        longTaskTotal: Math.round(vitals.longTaskTotal),
        longTasks: vitals.longTasks.length,
        totalBytes: vitals.totalBytes,
        byExt: Object.fromEntries(
          Object.entries(vitals.byExt)
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => [k, Math.round(v / 1024) + "KB"]),
        ),
        domContentLoaded: Math.round(vitals.domContentLoaded),
        loadEvent: Math.round(vitals.loadEvent),
        wall,
        biggest: vitals.resources
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, 8)
          .map((r) => `${Math.round(r.bytes / 1024)}KB ${r.name.replace(URL, "")}`),
      },
      null,
      2,
    ),
  );
  await context.close();
};

const browser = await chromium.launch();
try {
  await measure(browser, "Mobile (390x844, 4x CPU, Fast 3G)", {
    width: 390,
    height: 844,
    mobile: true,
    throttle: true,
  });
  await measure(browser, "Desktop (1280x800, no throttle)", {
    width: 1280,
    height: 800,
    mobile: false,
    throttle: false,
  });
} finally {
  await browser.close();
}
