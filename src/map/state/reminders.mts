// Reminders as the page has them: setting one, which subscribes to pushes and asks the Worker to watch the run,
// cancelling one, and what's kept (src/reminders/browser/store.mts), which is what's shown. A reminder and its watch
// for the Worker are kept in one edit, and sent after: one whose set the Worker hasn't answered yet is setting, one
// cancelled is gone at once and its cancel sent after, and whatever the Worker hasn't answered is sent again when
// the map loads or the phone comes back online, and decided once however often. A set the Worker refuses takes its
// reminder with it, or leaves it as the Worker still holds it, in the edit that takes the answer in, and the refusal
// is kept beside it until it's read. Pushes are subscribed to as social's asks are (src/reminders/browser/push.mts),
// straight from the tap that sets one. A reminder is the phone's own, for a trip or a visit, whatever's saved or marked going. A class's carries a queue of
// the visits after it (src/reminders/queue.mts), moved on as each passes, and topped up from the courses as pages open

import { r } from "bruh/reactive"
import { type Kept, type Queue, type Reminder, firstRide } from "../../reminders/reminder.mts"
import { type Subscription, SHIFT } from "../../reminders/watch.mts"
import { type Locate, type Resolver, toppedUp } from "../../reminders/queue.mts"
import * as api from "../../reminders/browser/api.mts"
import { type Ready, prepare as preparePush, reach, subscribe, subscribed } from "../../reminders/browser/push.mts"
import { type Reach, type Status, statusOf } from "../../reminders/status.mts"
import { cancelled, deviceKept, dismissed, forgotten, proposedAgain, reconciled, reminders, set, sync } from "../../reminders/browser/store.mts"
import { moveOn } from "../../reminders/browser/sync.mts"

export { support } from "../../reminders/browser/push.mts"
export type { Ready }

/** Ready for a tap, once it is, or never where reminders aren't set up */
export const ready = r<Ready | undefined>()

/** Readies a tap, once, trying again on the next call if the Worker couldn't be asked */
export const prepare = () =>
  preparePush().then(prepared => void (ready.value = prepared))

/** The reminders kept on this phone, by id, as every tab and the service worker have them */
export const kept = r((): ReadonlyMap<string, Kept> => new Map(Object.entries(reminders.value.value?.reminders ?? {})))
/** The ids of the reminders whose set the Worker hasn't answered yet */
export const setting = r((): ReadonlySet<string> => new Set(Object.keys(reminders.value.value?.held ?? {})))

/** Whether pushes reach this phone, as last looked: as the map loads, whenever it's come back to, and once a tap subscribes */
export const reachable = r<Reach>()

/** Looks again whether pushes reach this phone */
export const lookAgain = () =>
  reach().then(found => void (reachable.value = found), () => {})

/** How a kept reminder stands now (src/reminders/status.mts), taken as reaching the phone till that's been looked at */
export const statusIn = (id: string): Status => {
  const doc = reminders.value.value
  return doc ? statusOf(doc, id, reachable.value ?? "push") : { kind: "pending" }
}

/** s after its leave time a reminder is kept */
const KEPT = 2 * 3600

/** Sends what the Worker hasn't answered, where it can be reached, and gives the queue as its answer left it */
const told = (subscription?: Subscription) =>
  sync(subscription).catch(() => undefined)

/**
 * Catches the Worker up on what it hasn't answered, with the subscription the browser holds, as the Worker may have
 * none. A class reminder past its visit unheard goes on to its next first, and reminders long gone are dropped, as
 * the Worker's watches of them are over. Where pushes no longer reach the phone, the Worker forgets the device while
 * it holds any watch, as its pushes would fail, and the reminders stay, shown as won't arrive; the device itself
 * stays, as it's also what pins and marks are made as. Once pushes reach it again, each reminder still ahead that the
 * Worker holds nothing of is proposed again
 */
const catchUp = async () => {
  const now = Date.now() / 1000
  const { device, reminders: before, queue } = await reminders.read()
  if (!device)
    return
  const subscription = await subscribed()
  if (!subscription) {
    if (Object.keys(queue.state).length && await api.forget()) {
      await reminders.edit(forgotten)
      // A tap that subscribed meanwhile set what's now forgotten, so it's all set again
      if (await subscribed())
        await catchUp()
    }
    return
  }
  for (const { id, queue } of Object.values(before))
    if (queue)
      await moveOn(id, now)
  await reminders.edit(doc => {
    const isCurrent = ([id]: [string, unknown]) => !Object.hasOwn(doc.reminders, id) || doc.reminders[id].start >= now - KEPT
    return proposedAgain(reconciled(Object.entries(doc.reminders).every(isCurrent) ? doc : { ...doc, reminders: Object.fromEntries(Object.entries(doc.reminders).filter(isCurrent)), held: Object.fromEntries(Object.entries(doc.held).filter(isCurrent)) }), now)
  })
  await told(subscription)
}

let loaded: Promise<void> | undefined
export const loadKept = () =>
  loaded ??= Promise.all([lookAgain(), catchUp()]).then(() => {}, error => console.warn("The reminders kept here couldn't be read", error))

window.addEventListener("online", () => {
  if (loaded)
    void catchUp().catch(() => {})
})

// Notifications may have been turned on or off in Settings meanwhile, and once pushes reach the phone again, what the
// Worker forgot is set again
window.addEventListener("visibilitychange", () => {
  if (loaded && document.visibilityState === "visible")
    void lookAgain().then(catchUp).catch(() => {})
})

/**
 * Sets a reminder, given what's ready, which a tap's handler must call straight away for iOS to ask for permission:
 * kept here with its watch for the Worker, then sent. A class's comes with its queue (queueOf). Rejects only for one
 * that can't be kept or the Worker refuses, which takes it away again, with the Worker's reason as the error's cause
 */
export const remind = async (ready: Ready, reminder: Reminder, queue?: Queue) => {
  const subscription = await subscribe(ready)
  void lookAgain()
  const { id } = reminder
  // What the Worker forgot is set again with it, as pushes reach the phone again
  await reminders.edit(doc => set(proposedAgain(doc, Date.now() / 1000), { ...reminder, ...queue && { queue } }))
  const refusal = (await told(subscription))?.refused[id]
  if (refusal) {
    await reminders.edit(doc => dismissed(doc, id))
    throw new Error(`The reminder wasn't set: ${refusal.reason}`, { cause: refusal.reason })
  }
}

/** Subscribes again, straight from a tap, where pushes no longer reach the phone, and sets again what the Worker forgot */
export const subscribeAgain = async (ready: Ready) => {
  await subscribe(ready)
  await lookAgain()
  await catchUp()
}

/** The first bus of a reminder, as what makes a replan a different trip to the Worker */
const busOf = (reminder: Reminder) => {
  const ride = firstRide(reminder)
  return ride && `${ride.trip}@${ride.scheduled}`
}

/**
 * Whether a kept trip is still to be planned again: one yet to be left for, by a time yet to come, that the phone
 * hasn't been told of. Told, the trip is under way, or past, and a plan from here would be for another trip. A
 * laundry machine's is no trip
 */
export const isAhead = ({ start, by, last, laundry }: Kept, now: number) =>
  laundry === undefined && last === undefined && start > now && (by === undefined || by > now)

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
  await told(await subscribed())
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
