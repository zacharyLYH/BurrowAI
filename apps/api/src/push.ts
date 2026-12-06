import { sendNotification, setVapidDetails } from "web-push";
import type { PushPayload } from "@burrowai/types";
import { deletePushSubscription, listPushSubscriptions } from "./db.ts";

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
const vapidSubject = process.env.VAPID_SUBJECT;
const pushRelay = process.env.PUSH_RELAY;
const isPushConfigured = Boolean(
  (vapidPublicKey && vapidPrivateKey && vapidSubject) || pushRelay,
);
if (vapidPublicKey && vapidPrivateKey && vapidSubject && !pushRelay) {
  setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}

const isGoneEndpoint = (status?: number) => status === 404 || status === 410;

// Push is best-effort; a dead endpoint is removed, everything else is ignored.
export async function sendPush(userId: string, payload: PushPayload, endpoint?: string) {
  if (!isPushConfigured) return;
  const userSubscriptions = listPushSubscriptions(userId).filter(
    (savedSubscription) => !endpoint || savedSubscription.endpoint === endpoint,
  );
  await Promise.all(
    userSubscriptions.map(async (pushSubscription) => {
      if (pushRelay) {
        const relayResponse = await fetch(pushRelay, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: pushSubscription.endpoint, payload }),
        });
        if (isGoneEndpoint(relayResponse.status)) {
          deletePushSubscription(userId, pushSubscription.endpoint);
        }
        return;
      }
      try {
        await sendNotification(
          {
            endpoint: pushSubscription.endpoint,
            keys: { p256dh: pushSubscription.p256dh, auth: pushSubscription.auth },
          },
          JSON.stringify(payload),
        );
      } catch (deliveryError) {
        if (isGoneEndpoint((deliveryError as { statusCode?: number }).statusCode)) {
          deletePushSubscription(userId, pushSubscription.endpoint);
        }
      }
    }),
  );
}

export const notifyCompletion = (userId: string, burrowId: string, nodeId: string) =>
  sendPush(userId, {
    title: "BurrowAI",
    body: "Your answer is ready.",
    burrowId,
    nodeId,
    kind: "completion",
  });

export const notifyFailure = (userId: string, burrowId: string, nodeId: string) =>
  sendPush(userId, {
    title: "BurrowAI",
    body: "Your answer failed. Open BurrowAI to retry.",
    burrowId,
    nodeId,
    kind: "failure",
  });
