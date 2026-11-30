// The Worker's pushes, to a browser's push subscription as it's taken (src/reminders/watch.mts), which send-push
// encrypts (RFC 8291), signs with VAPID (RFC 8292) and posts (RFC 8030). What's here is notunh's: which push services
// it posts to (Subscription), that its pushes are about a bus, and so urgent, and that one not taken is worth a warning

import { type Sent, type Vapid, send } from "send-push"
import type { Subscription } from "../src/reminders/watch.mts"

export type { Sent, Vapid }

export { Subscription } from "../src/reminders/watch.mts"

/** Pushes a message, high urgency as these are about a bus, and warns of any the push service didn't take */
export const push = async (subscription: Subscription, message: string, vapid: Vapid, options: { ttl: number, topic: string }, now: number, fetch = globalThis.fetch): Promise<Sent> => {
  const sent = await send(subscription, message, vapid, { ...options, urgency: "high", now, fetch })
  if (sent.kind !== "sent")
    console.warn("A push wasn't taken", sent)
  return sent
}
