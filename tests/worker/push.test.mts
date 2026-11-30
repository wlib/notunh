// notunh's pushes, which send-push encrypts, signs and posts, and tests as its own (RFC 8291's example, VAPID, what
// each status means): what's notunh's is that each is one POST of high urgency, with its time to live and topic, and
// that a push not taken is warned of

import { test, expect, vi } from "vitest"
import { push, type Subscription } from "../../worker/push.mts"
import { browser, vapidKeys } from "./webpush.mts"

test("a push is one POST of high urgency to the endpoint, the browser reads it, and one the push service didn't take is warned of", async () => {
  const vapid = await vapidKeys()
  const { keys, decrypt } = await browser()
  const subscription: Subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys }
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  let request!: Request
  const sent = (status: number) => push(subscription, "{\"hello\":1}", vapid, { ttl: 120.4, topic: "r1" }, 1_790_000_000, async sent => (request = sent as Request, new Response(null, { status })))
  expect(await sent(201)).toEqual({ kind: "sent" })
  expect(warn).not.toHaveBeenCalled()
  expect(request.method).toBe("POST")
  expect(request.url).toBe(subscription.endpoint)
  expect(Object.fromEntries([...request.headers].filter(([name]) => name !== "authorization"))).toEqual({
    "content-encoding": "aes128gcm",
    "content-type":     "application/octet-stream",
    ttl:                "120",
    urgency:            "high",
    topic:              "r1"
  })
  expect(request.headers.get("authorization")).toMatch(/^vapid t=/)
  expect(await decrypt(new Uint8Array(await request.arrayBuffer()))).toBe("{\"hello\":1}")
  expect(await sent(410)).toEqual({ kind: "gone" })
  expect(warn).toHaveBeenLastCalledWith("A push wasn't taken", { kind: "gone" })
  const error = new TypeError("offline")
  expect(await push(subscription, "x", vapid, { ttl: 60, topic: "r1" }, 0, async () => { throw error })).toEqual({ kind: "retry", error })
  expect(warn).toHaveBeenCalledTimes(2)
  warn.mockRestore()
})
