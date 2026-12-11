import { apiFetch, apiJson } from "./api";

export type PushState = "loading" | "unsupported" | "off" | "on" | "blocked";

const isPushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const ensureServiceWorker = async () => {
  const existingRegistration = await navigator.serviceWorker.getRegistration();
  return existingRegistration ?? navigator.serviceWorker.register("/sw.js");
};

const readPushSubscription = async () => {
  if (!isPushSupported()) return null;
  const serviceWorkerRegistration = await ensureServiceWorker();
  return serviceWorkerRegistration.pushManager.getSubscription();
};

const urlBase64ToUint8Array = (base64Key: string) => {
  const paddedKey = `${base64Key}${"=".repeat((4 - (base64Key.length % 4)) % 4)}`;
  const binaryKey = atob(paddedKey.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binaryKey, (byteCharacter) => byteCharacter.charCodeAt(0));
};

export function registerPwa() {
  if (!("serviceWorker" in navigator)) return;
  void ensureServiceWorker().catch(() => undefined);
}

export async function pushState(): Promise<PushState> {
  if (!isPushSupported()) return "unsupported";
  try {
    const pushSubscription = await readPushSubscription();
    if (!pushSubscription) {
      return Notification.permission === "denied" ? "blocked" : "off";
    }
    const statusResponse = await apiFetch(
      `/api/push/status?endpoint=${encodeURIComponent(pushSubscription.endpoint)}`,
    );
    // A failed status read is not a missing browser feature; show it as off
    // and let enabling surface the real error.
    if (!statusResponse.ok) return "off";
    return ((await statusResponse.json()) as { subscribed: boolean }).subscribed
      ? "on"
      : "off";
  } catch {
    return "off";
  }
}

export async function enablePush() {
  if (!isPushSupported()) throw new Error("Notifications aren't supported in this browser");
  if (Notification.permission !== "granted") {
    const grantedPermission = await Notification.requestPermission();
    if (grantedPermission !== "granted") throw new Error("Notifications were not allowed");
  }

  const serverKeyResponse = await fetch("/api/push/key");
  const { key: serverKey } = (await serverKeyResponse.json()) as { key?: string };
  if (!serverKey) throw new Error("Notifications are not configured");

  const serviceWorkerRegistration = await ensureServiceWorker();
  const pushSubscription =
    (await serviceWorkerRegistration.pushManager.getSubscription()) ??
    (await serviceWorkerRegistration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(serverKey),
    }));
  const subscriptionJson = pushSubscription.toJSON();
  if (
    !subscriptionJson.endpoint ||
    !subscriptionJson.keys?.p256dh ||
    !subscriptionJson.keys.auth
  ) {
    throw new Error("Could not create a push subscription.");
  }
  const saveResponse = await apiJson("/push/subscription", "POST", {
    endpoint: subscriptionJson.endpoint,
    p256dh: subscriptionJson.keys.p256dh,
    auth: subscriptionJson.keys.auth,
  });
  if (!saveResponse.ok) throw new Error("Could not save this device.");
}

export async function sendTestPush(testId: string) {
  const pushSubscription = await readPushSubscription();
  if (!pushSubscription) throw new Error("Enable notifications on this device first.");
  const testResponse = await apiJson("/push/test", "POST", {
    endpoint: pushSubscription.endpoint,
    testId,
  });
  if (!testResponse.ok) throw new Error("Could not send a test notification.");
}

export function waitForTestPush(testId: string) {
  return new Promise<boolean>((resolve) => {
    let timeoutTimer = 0;
    const settleWait = (wasReceived: boolean) => {
      window.clearTimeout(timeoutTimer);
      navigator.serviceWorker.removeEventListener("message", handleWorkerMessage);
      resolve(wasReceived);
    };
    const handleWorkerMessage = (workerMessage: MessageEvent) => {
      if (workerMessage.data?.type === "push-received" && workerMessage.data.testId === testId) {
        settleWait(true);
      }
    };
    timeoutTimer = window.setTimeout(() => settleWait(false), 8000);
    navigator.serviceWorker.addEventListener("message", handleWorkerMessage);
  });
}

export const removePush = async () => {
  try {
    const pushSubscription = await readPushSubscription();
    if (!pushSubscription) return;
    // Plain fetch: detaching must not trigger the expired-session refresh loop.
    await fetch("/api/push/subscription", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: pushSubscription.endpoint }),
    }).catch(() => undefined);
    await pushSubscription.unsubscribe().catch(() => undefined);
  } catch {
    // A stale endpoint is removed by the next failed push.
  }
};
