// Reminders as the page has them: setting one, which subscribes to pushes and asks the Worker to watch the run,
// cancelling one, and what's kept (src/reminders/browser/store.mts), which is what's shown. A reminder and its watch
// for the Worker are kept in one edit, and sent after: one whose set the Worker hasn't answered yet is setting, one
// cancelled is gone at once and its cancel sent after, and whatever the Worker hasn't answered is sent again when
// the map loads or the phone comes back online, and decided once however often. A set the Worker refuses takes its
// reminder with it, or leaves it as the Worker still holds it, in the edit that takes the answer in, and the refusal
// is kept beside it until it's read. iOS asks for permission only straight from a tap, so the service worker and
// the Worker's key are made ready beforehand, and the tap subscribes at once
// (https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).
// A reminder is the phone's own, for a trip or a visit, whatever's saved or marked going. A class's carries a queue of
// the visits after it (src/reminders/queue.mts), moved on as each passes, and topped up from the courses as pages open

import { r } from "bruh/reactive"
import { subscribe } from "send-push/client"
import { type Kept, type Queue, type Reminder, firstRide } from "../../reminders/reminder.mts"
import { type Subscription, SHIFT } from "../../reminders/watch.mts"
import { type Locate, type Resolver, toppedUp } from "../../reminders/queue.mts"
import * as api from "../../reminders/browser/api.mts"
import { cancelled, deviceKept, dismissed, reconciled, reminders, set, sync } from "../../reminders/browser/store.mts"
import { moveOn } from "../../reminders/browser/sync.mts"

/** Whether this browser can be reminded: by push, once notunh is on the Home Screen, as iOS pushes only to web apps there (https://webkit.org/blog/13878/), or not at all */
export const support = (): "push" | "install" | "none" => {
  if (!("serviceWorker" in navigator))
    return "none"
  if ("PushManager" in window && "Notification" in window)
    return "push"
  // Safari outside a Home Screen app has no PushManager, and only it says whether it's standalone
  return "standalone" in navigator ? "install" : "none"
}

/** What a tap needs at hand to subscribe at once: the service worker, and the Worker's public key */
export type Ready = { registration: ServiceWorkerRegistration, key: Uint8Array<ArrayBuffer> }

/** Ready for a tap, once it is, or never where reminders aren't set up */
export const ready = r<Ready | undefined>()
let preparing: Promise<unknown> | undefined

/** Readies a tap, once, trying again on the next call if the Worker couldn't be asked */
export const prepare = () =>
  preparing ??= Promise.all([navigator.serviceWorker.ready, api.key()]).then(
    ([registration, key]) => ready.value = { registration, key },
    error => {
      console.info("Reminders aren't offered", error)
      preparing = undefined
    }
  )

/** The reminders kept on this phone, by id, as every tab and the service worker have them */
export const kept = r((): ReadonlyMap<string, Kept> => new Map(Object.entries(reminders.value.value?.reminders ?? {})))
/** The ids of the reminders whose set the Worker hasn't answered yet */
export const setting = r((): ReadonlySet<string> => new Set(Object.keys(reminders.value.value?.held ?? {})))
/** s after its leave time a reminder is kept */
const KEPT = 2 * 3600

const subscription = async () =>
  (await (await navigator.serviceWorker.ready).pushManager.getSubscription().catch(() => null))?.toJSON() as Subscription | undefined

/** The subscription pushes still reach this phone by, or none where notifications aren't allowed or it's gone */
const subscribed = async () =>
  window.Notification?.permission === "denied" ? undefined : await subscription()

/** Sends what the Worker hasn't answered, where it can be reached, and gives the queue as its answer left it */
const told = (subscription?: Subscription) =>
  sync(subscription).catch(() => undefined)

/**
 * Catches the Worker up on what it hasn't answered, with the subscription the browser holds, as the Worker may have
 * none. A class reminder past its visit unheard goes on to its next first, and reminders long gone are dropped, as
 * the Worker's watches of them are over. Reminders pushes no longer reach are dropped on both sides, the Worker told
 * while any are kept; the device itself stays, as it's also what pins and marks are made as
 */
const catchUp = async () => {
  const now = Date.now() / 1000
  const { device, reminders: before } = await reminders.read()
  if (!device)
    return
  const subscription = await subscribed()
  if (!subscription) {
    if (Object.keys(before).length) {
      await api.forget()
      await reminders.edit(doc => ({ ...doc, reminders: {}, held: {}, queue: { ...doc.queue, pending: {}, refused: {} } }))
    }
    return
  }
  for (const { id, queue } of Object.values(before))
    if (queue)
      await moveOn(id, now)
  await reminders.edit(doc => {
    const isCurrent = ([id]: [string, unknown]) => !Object.hasOwn(doc.reminders, id) || doc.reminders[id].start >= now - KEPT
    return reconciled(Object.entries(doc.reminders).every(isCurrent) ? doc : { ...doc, reminders: Object.fromEntries(Object.entries(doc.reminders).filter(isCurrent)), held: Object.fromEntries(Object.entries(doc.held).filter(isCurrent)) })
  })
  await told(subscription)
}

let loaded: Promise<void> | undefined
export const loadKept = () =>
  loaded ??= catchUp().catch(error => console.warn("The reminders kept here couldn't be read", error))

window.addEventListener("online", () => {
  if (loaded)
    void catchUp().catch(() => {})
})

/**
 * Sets a reminder, given what's ready, which a tap's handler must call straight away for iOS to ask for permission:
 * kept here with its watch for the Worker, then sent. A class's comes with its queue (queueOf). Rejects only for one
 * that can't be kept or the Worker refuses, which takes it away again
 */
export const remind = async ({ registration, key }: Ready, reminder: Reminder, queue?: Queue) => {
  const subscribed = await subscribe(registration, key) as Subscription
  const { id } = reminder
  await reminders.edit(doc => set(doc, { ...reminder, ...queue && { queue } }))
  const refusal = (await told(subscribed))?.refused[id]
  if (refusal) {
    await reminders.edit(doc => dismissed(doc, id))
    throw new Error(`The reminder wasn't set: ${refusal.reason}`)
  }
}

/** The first bus of a reminder, as what makes a replan a different trip to the Worker */
const busOf = (reminder: Reminder) => {
  const ride = firstRide(reminder)
  return ride && `${ride.trip}@${ride.scheduled}`
}

/**
 * Whether a kept trip is still to be planned again: one yet to be left for, by a time yet to come, that the phone
 * hasn't been told of. Told, the trip is under way, or past, and a plan from here would be for another trip
 */
export const isAhead = ({ start, by, last }: Kept, now: number) =>
  last === undefined && start > now && (by === undefined || by > now)

/**
 * Plans each kept trip still ahead again, as given, and where it wasn't planned yet, its leave time has moved by
 * SHIFT or its first bus has changed, keeps the fresh plan under the same id with its watch for the Worker, which
 * takes it as a replace. One the Worker refuses is kept as it was, as the Worker still holds that watch
 */
export const replan = async (again: (kept: Kept) => Reminder | undefined) => {
  if (!await deviceKept())
    return
  const now = Date.now() / 1000
  const fresh = [...kept.peek().values()].flatMap((reminder): Kept[] => {
    const planned = isAhead(reminder, now) ? again(reminder) : undefined
    // One not planned yet, as a class's next visit, takes its plan whatever it moves
    if (!planned || (reminder.legs.length && Math.abs(planned.start - reminder.start) < SHIFT && busOf(planned) === busOf(reminder)))
      return []
    return [{ ...planned, id: reminder.id, ...reminder.queue && { queue: { ...reminder.queue, travel: planned.end - planned.start } } }]
  })
  if (!fresh.length)
    return
  // Only what's still kept, as one cancelled since it was planned again stays so
  await reminders.edit(doc => fresh.reduce((doc, reminder) => Object.hasOwn(doc.reminders, reminder.id) ? set(doc, reminder) : doc, doc))
  await told(await subscription())
}

/**
 * Tops up every class reminder's queue from its section as the courses have it now, given where each visit is on
 * the map, as a page that has them opens. A visit it's for that's changed, as for a room change, is replaced, and the
 * Worker told under the same id, which it takes as a replace
 */
export const topUp = async (resolve: Resolver, locate: Locate) => {
  await loadKept()
  const now = Date.now() / 1000
  const { device, queue } = await reminders.edit(doc =>
    Object.values(doc.reminders).reduce((doc, reminder) => {
      const visits = reminder.queue && resolve(reminder.queue.section)
      const changed = visits && toppedUp(reminder, visits, locate, now)
      return changed && changed !== reminder ? set(doc, changed) : doc
    }, doc)
  )
  if (device && Object.keys(queue.pending).length)
    await told(await subscribed())
}

/** Cancels a reminder: gone here at once, and its cancel sent to the Worker */
export const cancel = async (id: string) => {
  if (!kept.peek().has(id))
    return
  await reminders.edit(doc => cancelled(doc, id))
  await told()
}
