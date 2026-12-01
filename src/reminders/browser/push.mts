// Web Push on this phone, for reminders and for social's asks alike: whether it can be had, what a tap needs at hand
// to subscribe at once, subscribing, and the subscription pushes reach it by now. iOS asks for permission only
// straight from a tap, so the service worker and the Worker's key are made ready beforehand, and the tap subscribes
// at once (https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

import { subscribe as subscribeTo } from "send-push/client"
import type { Subscription } from "../watch.mts"
import { key } from "./api.mts"

/** Whether this browser can be pushed to: now, once notunh is on the Home Screen, as iOS pushes only to web apps there (https://webkit.org/blog/13878/), or not at all */
export type Support = "push" | "install" | "none"

export const support = (): Support => {
  if (!("serviceWorker" in navigator))
    return "none"
  if ("PushManager" in window && "Notification" in window)
    return "push"
  // Safari outside a Home Screen app has no PushManager, and only it says whether it's standalone
  return "standalone" in navigator ? "install" : "none"
}

/** What a tap needs at hand to subscribe at once: the service worker, and the Worker's public key */
export type Ready = { registration: ServiceWorkerRegistration, key: Uint8Array<ArrayBuffer> }

let preparing: Promise<Ready | undefined> | undefined
let prepared: Ready | undefined

/**
 * Readies a tap, once: none where the Worker has no key, as where reminders aren't set up, or can't be asked, which
 * the next call asks again
 */
export const prepare = () =>
  preparing ??= Promise.all([navigator.serviceWorker.ready, key()]).then(
    ([registration, key]) => prepared = { registration, key },
    error => {
      console.info("Pushes aren't offered", error)
      preparing = undefined
      return undefined
    }
  )

/** What a tap has at hand, once prepare has readied it, for a tap's handler to subscribe with without waiting */
export const readied = () =>
  prepared

/**
 * Subscribes to pushes, asking for permission the first time, which iOS does only when this is called straight from
 * a tap. Rejects with a NotAllowedError where notifications are off
 */
export const subscribe = async ({ registration, key }: Ready) =>
  await subscribeTo(registration, key) as Subscription

/**
 * The subscription pushes still reach this phone by, or none where notifications aren't allowed or it's gone. Asked
 * only once they're allowed, as there can be none before, and WebKit can stall the page asking before it's been told
 */
export const subscribed = async () => {
  if (window.Notification?.permission !== "granted")
    return undefined
  const registration = await navigator.serviceWorker.ready
  return (await registration.pushManager.getSubscription().catch(() => null))?.toJSON() as Subscription | undefined
}

/**
 * Whether pushes reach this phone now: they do; a tap can subscribe, as permission's still to ask or the
 * subscription's gone; notifications are off for the site; notunh is to be added to the Home Screen first; or never
 */
export type Reach = "push" | "ask" | "denied" | Exclude<Support, "push">

export const reach = async (): Promise<Reach> => {
  const supported = support()
  if (supported !== "push")
    return supported
  if (window.Notification.permission === "denied")
    return "denied"
  return await subscribed().catch(() => undefined) ? "push" : "ask"
}
