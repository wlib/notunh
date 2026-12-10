import { test, expect } from "vitest"
import fc from "fast-check"
import { type PushScope, type Store, startPush } from "../../src/sw/push.mts"
import { type Wake, KINDS, WAKE_VERSION, pushOf } from "../../src/reminders/watch.mts"
import { type Kept, MIN_LEAD, laundryOf, watchOf } from "../../src/reminders/reminder.mts"
import { isGoneBy } from "../../src/reminders/queue.mts"

const NOW = 1_790_000_000
const KEPT: Kept = {
  id: "r1", from: { lat: 43.13, lon: -70.93, name: "Here" }, to: { lat: 43.14, lon: -70.94, name: "MUB" }, way: "w",
  legs: [{ kind: "walk", walk: 240, to: "Kingsbury Hall" }, { kind: "ride", trip: "t", route: "3", stop: "101", routeName: "3", stopName: "Kingsbury Hall", scheduled: NOW + 900, expected: NOW + 900, isLive: true }, { kind: "walk", walk: 120, to: "MUB" }],
  start: NOW + 600, end: NOW + 1500, headsUp: 300
}

/** A service worker scope with its notifications, windows, and kept reminders in memory, and what came of it all */
const world = ({ kept = new Map<string, Kept>([[KEPT.id, KEPT]]), cancelled = new Set<string>(), isStoreBroken = false, windows = [] as string[] } = {}) => {
  const listeners = new Map<string, (event: never) => void>()
  const shown: { title: string, options: NotificationOptions, isOpen: boolean }[] = []
  const opened: string[] = []
  const focused: string[] = []
  const scope: PushScope = {
    addEventListener: (type: string, listener: (event: never) => void) => void listeners.set(type, listener),
    registration: {
      showNotification: async (title, options) => void shown.push({ title, options, isOpen: true }),
      getNotifications: async ({ tag } = {}) =>
        shown.filter(notification => notification.isOpen && notification.options.tag === tag).map(notification => ({
          tag: notification.options.tag!,
          close: () => notification.isOpen = false
        }))
    },
    clients: {
      matchAll: async () => windows.map(url => ({ url, focus: async () => void focused.push(url) })),
      openWindow: async url => void opened.push(url)
    },
    location: { origin: "https://notunh.app" }
  } as PushScope
  const broken = () => {
    if (isStoreBroken)
      throw new Error("The cache is gone")
  }
  /** What the push handler did with what's kept, in order */
  const done: string[] = []
  const store: Store = {
    reminderOf: async id => {
      broken()
      return cancelled.has(id) ? "cancelled" : kept.get(id)
    },
    // As src/reminders/browser/sync.mts keeps a push: the newest as the last, but for one of a visit gone by
    pushed:     async wake => {
      broken()
      done.push(`pushed ${wake.reminder}`)
      const reminder = kept.get(wake.reminder)
      if (reminder && !isGoneBy(reminder, wake) && !(reminder.last && wake.at < reminder.last.at))
        kept.set(wake.reminder, { ...reminder, last: wake })
    },
    sync:       async () => {
      broken()
      done.push("told")
    }
  }
  startPush(scope, store, () => NOW)
  /** Dispatches an event and waits for what it waits on */
  const dispatch = async (type: string, event: object) => {
    const waits: Promise<unknown>[] = []
    listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => waits.push(promise) } as never)
    await Promise.all(waits)
  }
  const push = (data: unknown) =>
    dispatch("push", { data: data === undefined ? null : { json: () => typeof data === "string" ? JSON.parse(data) : data } })
  return { shown, opened, focused, kept, done, push, dispatch }
}

const wake = fc.record({
  v:        fc.constant(WAKE_VERSION),
  reminder: fc.constantFrom("r1", "r2"),
  kind:     fc.constantFrom(...KINDS),
  seen:     fc.record({ time: fc.integer({ min: NOW - 600, max: NOW + 3600 }), band: fc.integer({ min: 30, max: 600 }), isLive: fc.boolean(), status: fc.constantFrom("coming" as const, "cancelled" as const, "lost" as const, "passed" as const) }),
  at:       fc.integer({ min: NOW - 600, max: NOW })
}) satisfies fc.Arbitrary<Wake>

/** A push of a shape this worker doesn't know: an earlier one without a version, or a later version */
const foreign = fc.oneof(wake.map(({ v, ...rest }) => rest), wake.map(wake => ({ ...wake, v: 2 })), wake.map(wake => ({ ...wake, extra: true, v: 3 })))

test("every push shows exactly one notification, whatever it carries and whatever the phone still keeps", async () => {
  await fc.assert(fc.asyncProperty(
    fc.oneof(wake.map(pushOf), foreign.map(push => JSON.stringify(push)), fc.constant(undefined), fc.anything(), fc.constant("{\"reminder\":\"r1\"}")),
    fc.boolean(),
    async (data, isStoreBroken) => {
      const { shown, push } = world({ isStoreBroken })
      await push(data)
      expect(shown).toHaveLength(1)
      expect(shown[0].title.length).toBeGreaterThan(0)
    }
  ))
})

test("a reminder's notification is worded on the phone from what the Worker foretold, replaces the reminder's last one, and once shown is kept and the Worker told", async () => {
  const { shown, done, push } = world()
  await push(pushOf({ v: WAKE_VERSION, reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 120, isLive: true, status: "coming" }, at: NOW }))
  expect(shown[0].title).toBe("Leave in 9 min for MUB")
  expect(shown[0].options.body).toContain("MUB 10:38 AM")
  expect(shown[0].options).toMatchObject({ tag: "reminder-r1" })
  await push(pushOf({ v: WAKE_VERSION, reminder: "r1", kind: "over", seen: { time: NOW + 900, band: 120, isLive: false, status: "cancelled" }, at: NOW }))
  expect(shown.map(({ isOpen }) => isOpen)).toEqual([false, true])
  expect(shown[1].title).toBe("Bus 3 may not be coming")
  expect(done).toEqual(["pushed r1", "told", "pushed r1", "told"])
})

test("a push of a reminder cancelled here, which the Worker's still to hear of, says it's cancelled", async () => {
  const { shown, push } = world({ cancelled: new Set(["r1"]) })
  await push(pushOf({ v: WAKE_VERSION, reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 120, isLive: true, status: "coming" }, at: NOW }))
  expect(shown.map(({ title }) => title)).toEqual(["Reminder cancelled"])
})

test("a push of a shape this worker doesn't know shows a plain notification, and a push older than the last shown shows the last again", async () => {
  const foreign = world()
  await foreign.push(JSON.stringify({ reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 120, isLive: true, status: "coming" }, at: NOW }))
  expect(foreign.shown.map(({ title }) => title)).toEqual(["Leave soon"])
  const { shown, kept, push } = world()
  const newer: Wake = { v: WAKE_VERSION, reminder: "r1", kind: "update", seen: { time: NOW + 1200, band: 120, isLive: true, status: "coming" }, at: NOW - 60 }
  await push(pushOf(newer))
  await push(pushOf({ v: WAKE_VERSION, reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 120, isLive: true, status: "coming" }, at: NOW - 120 }))
  expect(shown.map(({ title, isOpen }) => `${title} ${isOpen ? "open" : "closed"}`)).toEqual(["Bus 3 now 10:33 AM closed", "Bus 3 now 10:33 AM open"])
  expect(kept.get("r1")?.last).toEqual(newer)
})

test("tapping a notification brings up an open map as it is, or opens one on the reminder's trip", async () => {
  const open = world({ windows: ["https://notunh.app/dining/", "https://notunh.app/map/place/Kingsbury+Hall"] })
  const notification = { tag: "reminder-r1", close: () => {} }
  await open.dispatch("notificationclick", { notification })
  expect(open.focused).toEqual(["https://notunh.app/map/place/Kingsbury+Hall"])
  expect(open.opened).toEqual([])
  const closed = world()
  await closed.dispatch("notificationclick", { notification })
  expect(closed.opened).toEqual(["https://notunh.app/map/?reminder=r1"])
})

test("a push for a walk-only reminder, one with a change past its margin, and one with a `by` are each worded on the phone, terse, and replace the reminder's last notification", async () => {
  const walked: Kept = { ...KEPT, id: "r1", legs: [{ kind: "walk", walk: 840, to: "MUB" }], start: NOW + 300, end: NOW + 1140 }
  const change: Kept = {
    ...KEPT, id: "r2",
    legs: [KEPT.legs[0], KEPT.legs[1], { kind: "ride", trip: "t2", route: "4", stop: "102", routeName: "4", stopName: "Main St", scheduled: NOW + 1500, expected: NOW + 1500, isLive: false }, KEPT.legs[2]],
    end: NOW + 2400, margin: 240
  }
  const byTime: Kept = { ...KEPT, id: "r3", by: NOW + 1800, margin: 300 }
  const { shown, push } = world({ kept: new Map([walked, change, byTime].map(kept => [kept.id, kept])) })
  const due = (reminder: string, time: number, band: number) =>
    push(pushOf({ v: WAKE_VERSION, reminder, kind: "due", seen: { time, band, isLive: true, status: "coming" }, at: NOW }))
  await due("r1", NOW + 300, 0)
  await due("r2", NOW + 900 + 300, 60)
  await due("r3", NOW + 900, 60)
  expect(shown.map(({ title, options }) => `${title} | ${options.body}`)).toEqual([
    "Leave in 5 min for MUB | 14 min walk to MUB, there 10:32 AM",
    "Leave in 15 min for MUB | Bus 3 at Kingsbury Hall 10:33 AM (5 min late) · 4 min walk · may miss the 10:38 AM change · Open notunh for another way to MUB.",
    "Leave in 10 min for MUB | Bus 3 at Kingsbury Hall 10:28 AM · 4 min walk · MUB 10:38 AM, before your 10:43 AM"
  ])
  for (const { options: { body } } of shown)
    expect(body!.length).toBeLessThan(160)
  // Each is the reminder's own, and a later push of one replaces it
  expect(shown.map(({ options }) => options.tag)).toEqual(["reminder-r1", "reminder-r2", "reminder-r3"])
  await due("r2", NOW + 900 + 240, 60)
  expect(shown.map(({ isOpen }) => isOpen)).toEqual([true, false, true, true])
  expect(shown[3].options.body).toBe("Bus 3 at Kingsbury Hall 10:32 AM (4 min late) · 4 min walk · MUB 10:57 AM")
})

test("a laundry machine's push says it's done and where, and its tap opens its room, or brings up the room open", async () => {
  const washer = laundryOf("l1", { lat: 43.14, lon: -70.93, name: "Stoke Hall G05" }, { room: "stoke-1", machine: "Washer 4" }, NOW + 1800)
  const { shown, push, dispatch, opened } = world({ kept: new Map([[washer.id, washer]]) })
  expect(watchOf(washer)).toEqual({ at: NOW + 1800 + MIN_LEAD, lead: MIN_LEAD })
  await push(pushOf({ v: WAKE_VERSION, reminder: "l1", kind: "due", seen: { time: NOW + 1800 + MIN_LEAD, band: 0, isLive: false, status: "coming" }, at: NOW + 1800 }))
  expect(shown.map(({ title, options }) => `${title} | ${options.body}`)).toEqual(["Washer 4 is done | Stoke Hall G05"])
  await dispatch("notificationclick", { notification: { tag: "reminder-l1", close: () => {} } })
  expect(opened).toEqual(["https://notunh.app/laundry/stoke-hall-g05/"])
  const there = world({ kept: new Map([[washer.id, washer]]), windows: ["https://notunh.app/map/", "https://notunh.app/laundry/stoke-hall-g05/"] })
  await there.dispatch("notificationclick", { notification: { tag: "reminder-l1", close: () => {} } })
  expect(there.focused).toEqual(["https://notunh.app/laundry/stoke-hall-g05/"])
})

test("[REM-05] a plain notification, shown for a push this worker can't read, opens the map when tapped, with no reminder asked for by an empty id, and takes the place of its reminder's earlier one where the push names it", async () => {
  const { shown, opened, push, dispatch } = world()
  await push("{")
  expect(shown.map(({ title }) => title)).toEqual(["Leave soon"])
  // A notification shown with no tag has an empty one
  await dispatch("notificationclick", { notification: { tag: shown[0].options.tag ?? "", close: () => {} } })
  expect(opened).toHaveLength(1)
  expect(new URL(opened[0]).pathname).toBe("/map/")
  expect(new URL(opened[0]).searchParams.has("reminder")).toBe(false)
  // A push of a shape it doesn't know that still names its reminder is shown under the reminder's tag, opening its trip
  await push(JSON.stringify({ reminder: "r1", kind: "due", at: NOW }))
  expect(shown[1]).toMatchObject({ title: "Leave soon", options: { tag: "reminder-r1" } })
  await dispatch("notificationclick", { notification: { tag: shown[1].options.tag!, close: () => {} } })
  expect(opened[1]).toBe("https://notunh.app/map/?reminder=r1")
})

test("[G-65] a tapped notification opens the map on its reminder's trip where no window is open, brings up an open You as it is, and opens a laundry machine's room", async () => {
  const tap = async (windows: string[], kept?: Map<string, Kept>) => {
    const { opened, focused, dispatch } = world({ windows, ...kept && { kept } })
    await dispatch("notificationclick", { notification: { tag: "reminder-r1", close: () => {} } })
    return { opened, focused }
  }
  expect(await tap([])).toEqual({ opened: ["https://notunh.app/map/?reminder=r1"], focused: [] })
  expect(await tap(["https://notunh.app/map/you"])).toEqual({ opened: [], focused: ["https://notunh.app/map/you"] })
  const laundry = new Map([["r1", laundryOf("r1", { lat: 43.13, lon: -70.93, name: "Adams Tower" }, { room: "room-1", machine: "Washer 4" }, NOW + 600)]])
  expect(await tap([], laundry)).toEqual({ opened: ["https://notunh.app/laundry/adams-tower/"], focused: [] })
  expect(await tap(["https://notunh.app/map/you"], laundry)).toEqual({ opened: ["https://notunh.app/laundry/adams-tower/"], focused: [] })
})
