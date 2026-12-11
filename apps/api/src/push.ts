import { sendNotification, setVapidDetails } from "web-push";
import type { PushPayload } from "@burrowai/types";
import { deletePushSubscription, getBurrow, listPushSubscriptions } from "./db.ts";
import { trace } from "./trace.ts";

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
  await trace.traced(
    "push.notify",
    { kind: payload.kind ?? "test", target: endpoint ? "one" : "all" },
    async () => {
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
    },
  );
}

const MESSAGE = {
  completion: "Your card is ready.",
  failure: "Couldn't finish this card. Open BurrowAI to retry.",
  recap: "Your podcast is ready.",
  "recap-failure": "Your podcast failed. Open BurrowAI to retry.",
} as const;

export const notify = (
  kind: keyof typeof MESSAGE,
  userId: string,
  burrowId: string,
  target: { nodeId?: string; recapId?: string } = {},
) =>
  sendPush(userId, {
    // The title names the burrow, so several running burrows stay distinguishable.
    title: getBurrow(userId, burrowId)?.burrow.title || "BurrowAI",
    body: MESSAGE[kind],
    burrowId,
    ...(target.nodeId ? { nodeId: target.nodeId } : {}),
    ...(target.recapId ? { recapId: target.recapId } : {}),
    kind,
  });
