// The page's reminders (src/map/state/reminders.mts) against a Worker and a browser of their own: each tab is the
// module loaded afresh over the same storage, the Worker is the device's Reminders object as far as a phone can tell
// (what's proposed decided once, by bruh/propose's `decide` itself: a watch set in place of any of its id, a cancel
// that deletes, refusals in words, the last subscription kept), and the service worker's push handler
// (src/sw/push.mts) reads and edits the same storage, as src/sw/sw.mts has it

import { test, expect, vi, beforeEach, afterEach } from "vitest"
import { flush } from "bruh/reactive"
import { type Decided, type Sent, decide } from "bruh/propose"
import { type Kept, type Reminder, unplanned, watchOf } from "../../src/reminders/reminder.mts"
import { type Command, type Subscription, type Wake, type Watch, type Watches, SHIFT, WAKE_VERSION, commanded, pushOf } from "../../src/reminders/watch.mts"
import { type Locate, queueOf } from "../../src/reminders/queue.mts"
import type { Visit } from "../../src/shared/visit.mts"
import { type PushScope, startPush } from "../../src/sw/push.mts"
import { browserStorage } from "./browser.mts"

// Now, in seconds, as the page drops reminders of buses long gone: a Wednesday noon in term, which the page's clock is set to
const NOW = Date.UTC(2026, 9, 7, 16) / 1000
const KEY = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
const REMINDER: Reminder = {
  id: "r1", from: { lat: 43.13, lon: -70.93, name: "Here" }, to: { lat: 43.14, lon: -70.94, name: "MUB" }, way: "w",
  legs: [{ kind: "walk", walk: 240, to: "Kingsbury Hall" }, { kind: "ride", trip: "t", route: "3", stop: "101", routeName: "3", stopName: "Kingsbury Hall", scheduled: NOW + 900, expected: NOW + 900, isLive: true }, { kind: "walk", walk: 120, to: "MUB" }],
  start: NOW + 600, end: NOW + 1500, headsUp: 300
}
const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/stub", keys: { p256dh: "BCVxsr7N", auth: "BTBZMqHH" } }

type Tab = typeof import("../../src/map/state/reminders.mts")
/** A procedure called, by its name, as the device its bearer token names, with its arguments */
type Asked = { name: string, device?: string, secret?: string, args: unknown[], body: string }

let storage: ReturnType<typeof browserStorage>
/**
 * What the Worker was asked, and how it answers: taking everything, unreachable, refusing every watch it doesn't
 * hold already (as one too far ahead), full, or asked too often from this address
 */
let asked: Asked[]
/** Every command the Worker decided, taken or refused, as `set <id>` or `cancel <id>` */
let decided: string[]
/** What the Worker keeps of the device's queue: the number its commands are decided through, and refusals unheard */
let proposers: Decided<Watches>["proposers"]
let worker: "up" | "down" | "refusing" | "full" | "limited"
/** Something to do once the Worker has answered, before the page hears */
let answered: (() => unknown) | undefined
let online: (() => void)[]
let isSubscribed: boolean
/** The device's Reminders object: the watches it holds, by id, and the subscription it was last given */
let watches: Map<string, Watch>
let subscriptionKept: unknown

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW * 1000)
  storage = browserStorage()
  asked = []
  decided = []
  worker = "up"
  answered = undefined
  online = []
  isSubscribed = true
  watches = new Map()
  proposers = {}
  subscriptionKept = undefined
  const subscription = { toJSON: () => SUBSCRIPTION }
  const registration = { pushManager: { subscribe: async () => subscription, getSubscription: async () => isSubscribed ? subscription : null } }
  vi.stubGlobal("caches", storage.caches)
  vi.stubGlobal("BroadcastChannel", storage.BroadcastChannel)
  vi.stubGlobal("navigator", { locks: storage.locks, serviceWorker: { ready: Promise.resolve(registration) }, onLine: true })
  vi.stubGlobal("window", { PushManager: true, Notification: { permission: "granted" }, addEventListener: (type: string, listener: () => void) => void (type === "online" && online.push(listener)) })
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const name = new URL(input, "https://notunh.app").pathname.replace(/^\/api\//, "")
    if (name === "pushKey")
      return Response.json({ key: KEY })
    // No cookie keeps a device here, so a device is made
    if (name === "session")
      return new Response(null, { status: 204 })
    const args = JSON.parse(init.body as string) as unknown[]
    const secret = new Headers(init.headers).get("authorization") ?? undefined
    asked.push({ name, device: secret?.match(/^Bearer ([\w-]+)\./)?.[1], secret, args, body: init.body as string })
    if (worker === "down")
      throw new TypeError("Failed to fetch")
    if (name === "forgetDevice") {
      watches.clear()
      proposers = {}
    }
    if (name !== "reminders")
      return new Response(null, { status: 204 })
    const [sent, subscription] = args as [Sent<Command>, Subscription | undefined]
    if (worker === "limited" && sent.proposals.some(({ command }) => command.kind === "set"))
      return new Response("Too many reminders set from here; try again in a minute", { status: 429 })
    const deciding = (state: Watches, command: Command) => {
      decided.push(`${command.kind} ${command.id}`)
      const isHeld = command.kind === "set" && JSON.stringify(state[command.id]) === JSON.stringify(command.watch)
      const refusal =
        command.kind === "cancel"                              ? undefined :
        worker === "refusing" && !isHeld                       ? "Too far ahead" :
        worker === "full" && !Object.hasOwn(state, command.id) ? "At most 10 reminders at once" :
        !subscription && !subscriptionKept                     ? "No subscription to push to" :
                                                                 undefined
      if (refusal)
        return { refused: refusal }
      subscriptionKept = subscription ?? subscriptionKept
      return { state: commanded(state, command) }
    }
    const { decided: next, answer } = decide({ state: Object.fromEntries(watches), v: Date.now() + asked.length, proposers }, asked.at(-1)!.device!, sent, deciding, { pending: 32, bytes: 1024 })
    watches = new Map(Object.entries(next.state))
    proposers = next.proposers
    await answered?.()
    return Response.json(answer)
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A watch the Worker took before this test, as from another version of the page */
const setBefore = ({ id, watch, subscription }: { id: string, watch: Watch, subscription?: Subscription }) => {
  watches.set(id, watch)
  subscriptionKept = subscription ?? subscriptionKept
}

/** A reminder as kept now, unless it's cancelled */
const keptOf = async (id: string): Promise<Kept | undefined> => {
  const { reminders } = await import("../../src/reminders/browser/store.mts")
  return (await reminders.read()).reminders[id]
}

/** A tab: the page's reminders loaded afresh, as another window's are */
const tab = async (): Promise<Tab> => {
  vi.resetModules()
  const loaded = await import("../../src/map/state/reminders.mts")
  await loaded.prepare()
  await loaded.loadKept()
  flush()
  return loaded
}

/** Lets what's queued run, as the notices between contexts arrive a task later */
const idle = async () => {
  for (let i = 0; i < 4; i++)
    await new Promise(resolve => setTimeout(resolve))
  flush()
}

const states = (page: Tab) =>
  [...page.kept.peek().values()].map(({ id }) => `${id} ${page.setting.peek().has(id) ? "setting" : "set"}`)

/** The watches the Worker was asked to set, in order, each with the subscription sent beside it */
const sets = () =>
  asked.flatMap(({ name, args: [sent, subscription] }) => name === "reminders"
    ? (sent as Sent<Command>).proposals.flatMap(({ command }) => command.kind === "set" ? [{ id: command.id, watch: command.watch, subscription: subscription as Subscription | undefined }] : [])
    : [])

/** A service worker over the same storage, and the notifications it's shown, as src/sw/sw.mts starts it */
const serviceWorker = async () => {
  vi.resetModules()
  const store = await import("../../src/reminders/browser/store.mts")
  const { pushed } = await import("../../src/reminders/browser/sync.mts")
  const shown: string[] = []
  const shownBodies: string[] = []
  let onPush: ((event: { data: { json(): unknown }, waitUntil(promise: Promise<unknown>): void }) => void) | undefined
  const scope = {
    addEventListener: (type: string, listener: unknown) => void (type === "push" && (onPush = listener as typeof onPush)),
    registration: {
      showNotification: async (title: string, { body }: NotificationOptions) => void (shown.push(title), shownBodies.push(body ?? "")),
      getNotifications: async () => []
    },
    clients: { matchAll: async () => [], openWindow: async () => {} },
    location: { origin: "https://notunh.app" }
  } as unknown as PushScope
  startPush(scope, {
    reminderOf: store.reminderOf,
    pushed:     wake => pushed(wake, NOW),
    sync:       () => store.sync(isSubscribed ? SUBSCRIPTION : undefined)
  }, () => NOW)
  return {
    shown,
    shownBodies,
    push: async (data: string) => {
      const waits: Promise<unknown>[] = []
      onPush!({ data: { json: () => JSON.parse(data) }, waitUntil: promise => void waits.push(promise) })
      await Promise.all(waits)
      await idle()
    }
  }
}

test("two tabs setting their first reminder at once share one device, and each reminder is set with the Worker once", async () => {
  const [a, b] = await Promise.all([tab(), tab()])
  await Promise.all([a.remind(a.ready.peek()!, REMINDER), b.remind(b.ready.peek()!, { ...REMINDER, id: "r2" })])
  await idle()
  expect(decided.sort()).toEqual(["set r1", "set r2"])
  expect(new Set(asked.map(({ device }) => device)).size).toBe(1)
  expect(new Set(asked.map(({ secret }) => secret)).size).toBe(1)
  expect(asked[0].secret).toMatch(/^Bearer [\w-]{22}\.[\w-]{43}$/)
  // Every tab shows what's kept, the other's included, as does one opened after
  for (const page of [a, b, await tab()])
    expect(states(page).sort()).toEqual(["r1 set", "r2 set"])
})

test("a reminder the Worker took whose answer the phone couldn't store stays setting, here and stored, as no page could be sure of it otherwise, and is told again when the map next loads, which changes nothing the Worker holds", async () => {
  const page = await tab()
  answered = () => storage.setFailing(true)
  await page.remind(page.ready.peek()!, REMINDER)
  storage.setFailing(false)
  answered = undefined
  await idle()
  expect(states(page)).toEqual(["r1 setting"])
  const stored = () => Object.hasOwn((storage.entriesOf("reminders-v1").get("/state.json") as { document: { held: object } }).document.held, "r1") ? "setting" : "set"
  expect(stored()).toBe("setting")
  const taken = new Map(watches)
  const later = await tab()
  expect(stored()).toBe("set")
  expect(states(later)).toEqual(["r1 set"])
  expect(sets().map(({ id }) => id)).toEqual(["r1", "r1"])
  expect(watches).toEqual(taken)
})

test("a reminder the Worker took whose answer never came stays setting, and is told again under the same id when the map next loads, which changes nothing the Worker holds", async () => {
  const page = await tab()
  answered = () => {
    throw new TypeError("Failed to fetch")
  }
  await page.remind(page.ready.peek()!, REMINDER)
  answered = undefined
  await idle()
  expect(states(page)).toEqual(["r1 setting"])
  const taken = new Map(watches)
  const later = await tab()
  expect(sets().map(({ id }) => id)).toEqual(["r1", "r1"])
  expect(watches).toEqual(taken)
  expect(states(later)).toEqual(["r1 set"])
})

test("a reminder the Worker refuses, as too far ahead or one too many, is dropped, with why, and nothing of it left with the Worker, and one it can't be told of, or that too many were set from the address for, is kept as setting until it can", async () => {
  const page = await tab()
  worker = "refusing"
  await expect(page.remind(page.ready.peek()!, REMINDER)).rejects.toThrow("The reminder wasn't set: Too far ahead")
  await idle()
  expect(states(page)).toEqual([])
  worker = "full"
  await expect(page.remind(page.ready.peek()!, { ...REMINDER, id: "r2" })).rejects.toThrow("The reminder wasn't set: At most 10 reminders at once")
  await idle()
  expect(states(page)).toEqual([])
  // Each refused is gone from the phone altogether, and as the Worker says it holds nothing of either, nothing more is asked
  expect(decided).toEqual(["set r1", "set r2"])
  expect(watches.size).toBe(0)
  const store = await import("../../src/reminders/browser/store.mts")
  expect((await store.reminders.read()).reminders).toEqual({})
  worker = "down"
  await page.remind(page.ready.peek()!, { ...REMINDER, id: "r3" })
  await idle()
  expect(states(page)).toEqual(["r3 setting"])
  worker = "limited"
  const told = asked.length
  online.forEach(listener => listener())
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(told))
  await idle()
  expect(states(page)).toEqual(["r3 setting"])
  worker = "up"
  online.forEach(listener => listener())
  await vi.waitFor(() => expect(states(page)).toEqual(["r3 set"]))
})

test("a reminder cancelled offline is gone at once, a push arriving meanwhile says it's cancelled, and the Worker hears once the phone's back online", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  worker = "down"
  await page.cancel("r1")
  await idle()
  expect(states(page)).toEqual([])
  const sw = await serviceWorker()
  await sw.push(pushOf({ v: WAKE_VERSION, reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 60, isLive: true, status: "coming" }, at: NOW }))
  expect(sw.shown).toEqual(["Reminder cancelled"])
  worker = "up"
  online.forEach(listener => listener())
  await vi.waitFor(() => expect(decided).toEqual(["set r1", "cancel r1"]))
})

test("reminders pushes no longer reach are kept to show as won't arrive, the Worker forgets the device once, which stays, and once pushes reach the phone again each is set again", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  isSubscribed = false
  const later = await tab()
  await idle()
  expect(states(later)).toEqual(["r1 set"])
  expect(asked.at(-1)).toMatchObject({ name: "forgetDevice", device: asked[0].device })
  expect(watches.size).toBe(0)
  const store = await import("../../src/reminders/browser/store.mts")
  expect((await store.deviceKept())?.id).toBe(asked[0].device)
  expect((await store.reminders.read()).queue.state).toEqual({})
  // The Worker holds nothing now, so there's nothing more to tell it when the map loads again
  const told = asked.length
  await tab()
  expect(asked).toHaveLength(told)

  // Subscribed again, the map sets it again as it loads, under the same id, with the subscription
  isSubscribed = true
  await tab()
  await vi.waitFor(() => expect(watches.get("r1")).toEqual(watchOf(REMINDER)))
  expect(sets().at(-1)).toMatchObject({ id: "r1", subscription: SUBSCRIPTION })
  expect((await store.reminders.read()).queue.pending).toEqual({})
})

test("a reminder whose watch the Worker was done with, once its push came, isn't set again as the map loads, nor said to be unsent", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  const sw = await serviceWorker()
  await sw.push(pushOf({ v: WAKE_VERSION, reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 60, isLive: true, status: "coming" }, at: NOW }))
  // The Worker drops a watch it's done with, which the next answer says
  watches.delete("r1")
  const later = await tab()
  await idle()
  expect(sets().map(({ id }) => id)).toEqual(["r1"])
  expect(later.statusIn("r1")).toEqual({ kind: "set" })
})

test("a reminder's trip is planned again when the map loads, and kept as planned afresh only when its leave time moved by SHIFT or its first bus changed, the Worker told under the same id only of a watch that's changed", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  await page.remind(page.ready.peek()!, { ...REMINDER, id: "r2" })
  const puts = () => sets().map(({ id, watch }) => `${id} ${JSON.stringify(watch)}`)
  expect(puts()).toHaveLength(2)
  // Planned again a little earlier, and with the same bus: nothing to tell
  await page.replan(kept => ({ ...kept, start: kept.start - SHIFT + 1 }))
  expect(puts()).toHaveLength(2)
  // r1 now leaves SHIFT later, r2 rides a later bus
  const ride = REMINDER.legs[1] as Extract<Reminder["legs"][number], { kind: "ride" }>
  await page.replan(kept => kept.id === "r1"
    ? { ...kept, start: kept.start + SHIFT }
    : { ...kept, legs: [kept.legs[0], { ...ride, trip: "t2", scheduled: ride.scheduled + 1200, expected: ride.expected + 1200 }, kept.legs[2]] })
  // Leaving later for the same bus is the same watch, so only the other is told
  expect(puts().slice(2)).toEqual([
    `r2 ${JSON.stringify({ at: NOW + 2100, lead: 540, run: { stop: "101", route: "3", trip: "t2" } })}`
  ])
  await idle()
  expect(states(page).sort()).toEqual(["r1 set", "r2 set"])
  const store = await import("../../src/reminders/browser/store.mts")
  expect((await keptOf("r1"))?.start).toBe(REMINDER.start + SHIFT)
  expect((await keptOf("r2"))?.legs[1]).toMatchObject({ trip: "t2" })
  // One that can't be planned now, or is cancelled, is left as it is
  await page.cancel("r2")
  await page.replan(kept => kept.id === "r1" ? undefined : { ...kept, start: kept.start + 7200, headsUp: 900 })
  expect(puts()).toHaveLength(3)
})

test("only a trip still ahead, untold, is planned again: not one left for, past its time, or pushed about, and a replan the Worker denies or can't take leaves the plan it still holds", async () => {
  const first = await tab()
  await first.remind(first.ready.peek()!, REMINDER)
  await first.remind(first.ready.peek()!, { ...REMINDER, id: "r2", start: NOW - 30 })
  await first.remind(first.ready.peek()!, { ...REMINDER, id: "r3", by: NOW - 1 })
  await first.remind(first.ready.peek()!, { ...REMINDER, id: "r4" })
  // r4's push came, which a tab opened after sees
  const sw = await serviceWorker()
  await sw.push(pushOf({ v: WAKE_VERSION, reminder: "r4", kind: "due", seen: { time: NOW + 900, band: 60, isLive: true, status: "coming" }, at: NOW - 60 }))
  const page = await tab()
  const store = await import("../../src/reminders/browser/store.mts")
  const puts = () => sets().map(({ id }) => id)
  expect(puts()).toHaveLength(4)
  const planned: string[] = []
  /** The trip planned again to leave SHIFT later, with as much more of a heads-up, which is another watch */
  const again = (kept: Kept) => ({ ...kept, start: kept.start + SHIFT, headsUp: kept.headsUp + SHIFT })
  await page.replan(kept => {
    planned.push(kept.id)
    return again(kept)
  })
  expect(planned).toEqual(["r1"])
  expect(puts().slice(4)).toEqual(["r1"])
  expect((await keptOf("r1"))?.start).toBe(REMINDER.start + SHIFT)
  // Refused, the fresh plan is dropped for the one the Worker says it still watches
  worker = "refusing"
  await page.replan(again)
  expect(puts().slice(5)).toEqual(["r1"])
  await idle()
  expect(await keptOf("r1")).toMatchObject({ start: REMINDER.start + SHIFT })
  expect(states(page)).toContain("r1 set")
  // Not taken just now, it's kept as setting, and told again once it can be
  worker = "limited"
  await page.replan(again)
  await idle()
  expect(await keptOf("r1")).toMatchObject({ start: REMINDER.start + 2 * SHIFT })
  expect(states(page)).toContain("r1 setting")
  worker = "up"
  online.at(-1)!()
  await vi.waitFor(() => expect(states(page)).toContain("r1 set"))
  expect(watches.get("r1")).toEqual(watchOf((await keptOf("r1"))!))
})

/** A class's meetings, a day apart from tomorrow, in a room, as the courses would resolve its section */
const meetings = (where: string, count = 12): Visit[] =>
  Array.from({ length: count }, (_, i) => ({
    destination: { place: "Kingsbury Hall", where },
    arriveBy:    (NOW + (i + 1) * 86_400) * 1000,
    offset:      300_000,
    occurrence:  { id: `cs518-01:${i}`, title: "CS 518" }
  }))
const SECTION = "202610:12496"
const locate: Locate = () => ({ lat: 43.1361, lon: -70.9353, name: "Kingsbury Hall" })
const HERE = { ...REMINDER.from, isYou: true as const }

/** A class reminder for the first of some meetings, not planned yet, and its queue, set ten minutes ago */
const classReminder = (visits: Visit[]) => {
  const reminder = unplanned("c1", HERE, { visit: visits[0], to: locate(visits[0])! }, 900)
  return { reminder, queue: queueOf(reminder, SECTION, visits, locate, NOW - 600) }
}

/** What the Worker must never be told of a class: what it is, its section, or where */
const COURSE = /CS 518|202610:12496|N343|N113|Kingsbury/

test("a visit's reminder needs nothing saved or going, the Worker is asked what a trip's would ask, and never what the class is or where", async () => {
  const page = await tab()
  const visit = meetings("N343")[0]
  const forVisit: Reminder = { ...REMINDER, id: "v1", visit, by: REMINDER.end }
  await page.remind(page.ready.peek()!, forVisit)
  const { reminder, queue } = classReminder(meetings("N343"))
  await page.remind(page.ready.peek()!, reminder, queue)
  await page.remind(page.ready.peek()!, REMINDER)
  const [visited, queued, trip] = sets()
  // The same watch as the trip's, and only its id, a subscription and a watch besides
  expect(visited.watch).toEqual(trip.watch)
  expect(visited.watch).toEqual(watchOf(REMINDER))
  expect(queued.watch).toEqual({ at: Math.round(visit.arriveBy / 1000 - 300) - 900, lead: 300 })
  for (const setting of sets())
    expect(Object.keys(setting).sort()).toEqual(["id", "subscription", "watch"])
  for (const { body } of asked)
    expect(body).not.toMatch(COURSE)
  await idle()
  expect(states(page)).toEqual(["v1 set", "c1 set", "r1 set"])
})

test("un-going leaves the reminder: it's the phone's own, for the visit", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, { ...REMINDER, visit: { ...meetings("MUB 330")[0], occurrence: { id: "pin1", title: "Board games" } } })
  const before = asked.length
  const social = await import("../../src/social/browser/api.mts")
  await social.setGoing("pin1", true).catch(() => {})
  await social.setGoing("pin1", false).catch(() => {})
  expect(asked.slice(before).every(({ name }) => name === "setGoing")).toBe(true)
  expect(asked.length).toBeGreaterThan(before)
  expect(states(await tab())).toEqual(["r1 set"])
})

test("a class reminder goes on to its next meeting once a push of the current one is shown, set with the Worker under the same id, the same push again moving it no further", async () => {
  const page = await tab()
  const visits = meetings("N343")
  const { reminder, queue } = classReminder(visits)
  await page.remind(page.ready.peek()!, reminder, queue)
  const sw = await serviceWorker()
  const due = pushOf({ v: WAKE_VERSION, reminder: "c1", kind: "due", seen: { time: reminder.start, band: 0, isLive: false, status: "coming" }, at: NOW - 5 })
  await sw.push(due)
  await sw.push(due)
  expect(sets().map(({ id }) => id)).toEqual(["c1", "c1"])
  expect(sets()[1].watch).toEqual({ at: Math.round(visits[1].arriveBy / 1000 - 300) - 900, lead: 300 })
  expect(decided).toEqual(["set c1", "set c1"])
  for (const { body } of asked)
    expect(body).not.toMatch(COURSE)
  // The same push again is of a meeting gone by, which only says to look
  expect(sw.shown).toEqual([expect.stringMatching(/^Leave in/), "Leave soon"])
  const store = await import("../../src/reminders/browser/store.mts")
  expect(await keptOf("c1")).toMatchObject({ visit: visits[1], queue: { next: visits.slice(2, 10).map(visit => ({ visit, to: locate(visit) })) } })
  await idle()
  expect(states(page)).toEqual(["c1 set"])
})

test("opening a page tops a class reminder up from the courses, a room change replacing its queue and its visit, and the Worker told under the same id only of a watch that's changed", async () => {
  const page = await tab()
  const { reminder, queue } = classReminder(meetings("N343"))
  await page.remind(page.ready.peek()!, reminder, queue)
  // Nothing's changed: nothing to tell
  const told = asked.length
  await page.topUp(() => meetings("N343"), locate)
  expect(asked).toHaveLength(told)
  // The section moved rooms
  const moved = meetings("N113")
  await page.topUp(section => section === SECTION ? moved : [], locate)
  // The same times in another room are the same watch, so the Worker has nothing new to hear
  expect(sets().map(({ id }) => id)).toEqual(["c1"])
  const store = await import("../../src/reminders/browser/store.mts")
  const kept = await keptOf("c1")
  expect(kept).toMatchObject({ visit: moved[0] })
  expect([kept!.visit, ...kept!.queue!.next.map(({ visit }) => visit)]).toEqual(moved.slice(0, 10))
  // A meeting dropped is another watch, which it's told of
  await page.topUp(section => section === SECTION ? moved.slice(1) : [], locate)
  expect(sets().map(({ id }) => id)).toEqual(["c1", "c1"])
  expect(sets()[1].watch).toEqual({ at: Math.round(moved[1].arriveBy / 1000 - 300) - 900, lead: 300 })
  await idle()
  expect(states(page)).toEqual(["c1 set"])
})

test("a class reminder past its meeting unheard, as with the phone off, goes on to the next still to come when the map loads", async () => {
  const visits = meetings("N343").map((visit, i) => ({ ...visit, arriveBy: visit.arriveBy - 3 * 86_400_000 + (i > 1 ? 0 : -3600_000) }))
  const { reminder, queue } = classReminder(visits.slice(2))
  const missed = { ...reminder, ...unplanned("c1", HERE, { visit: visits[0], to: locate(visits[0])! }, 900) }
  vi.resetModules()
  const store = await import("../../src/reminders/browser/store.mts")
  await store.device()
  const set = { ...missed, queue: { ...queue, since: NOW - 4 * 86_400 } }
  await store.reminders.edit(doc => ({ ...doc, reminders: { c1: set }, queue: { ...doc.queue, state: { c1: watchOf(set) } } }))
  // Set with the Worker days ago, with the subscription it still keeps
  setBefore({ id: "c1", watch: watchOf(missed), subscription: SUBSCRIPTION })
  await tab()
  // The first two queued are still behind, so it goes on to the first ahead
  const ahead = visits.slice(2).find(visit => visit.arriveBy - visit.offset > NOW * 1000)!
  expect(await keptOf("c1")).toMatchObject({ visit: ahead })
  expect(sets().map(({ id }) => id)).toEqual(["c1"])
  expect(decided).toEqual(["set c1"])
})

test("a push shown while the page changes the reminder it's of writes over nothing: the page's change and the push's wake are both kept, whichever the lock takes first", async () => {
  const page = await tab()
  for (const pageFirst of [true, false]) {
    await page.remind(page.ready.peek()!, REMINDER)
    const sw = await serviceWorker()
    const store = await import("../../src/reminders/browser/store.mts")
    const wake: Wake = { v: WAKE_VERSION, reminder: "r1", kind: "due", seen: { time: NOW + 900, band: 60, isLive: true, status: "coming" }, at: NOW - 60 }
    // The page changes the reminder's heads-up as the service worker shows its push
    const change = () => store.reminders.edit(doc => store.set(doc, { ...doc.reminders.r1, headsUp: 600 }))
    const push = () => sw.push(pushOf(wake))
    await Promise.all(pageFirst ? [change(), push()] : [push(), change()])
    expect(await keptOf("r1")).toMatchObject({ headsUp: 600, last: wake })
    expect(sw.shown).toHaveLength(1)
    await page.cancel("r1")
  }
})

test("everything a phone offline a long while has set and cancelled is sent once the Worker's reached, each reminder once and as it last stood, in one exchange", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  worker = "down"
  for (let i = 0; i < 8; i++) {
    await page.remind(page.ready.peek()!, { ...REMINDER, id: `off-${i}` })
    await page.replan(kept => kept.id === `off-${i}` ? { ...kept, start: kept.start + SHIFT } : undefined)
    if (i % 2)
      await page.cancel(`off-${i}`)
  }
  await page.cancel("r1")
  worker = "up"
  const told = asked.length
  decided = []
  const store = await import("../../src/reminders/browser/store.mts")
  await store.sync(SUBSCRIPTION)
  expect(asked.length - told).toBe(1)
  expect(decided.toSorted()).toEqual(["cancel r1", ...Array.from({ length: 8 }, (_, i) => `${i % 2 ? "cancel" : "set"} off-${i}`)].toSorted())
  expect([...watches.keys()].sort()).toEqual(["off-0", "off-2", "off-4", "off-6"])
  expect((await store.reminders.read()).held).toEqual({})
  await idle()
  expect(states(page).sort()).toEqual(["off-0 set", "off-2 set", "off-4 set", "off-6 set"])
})

//#region What a set comes to, and what versions before left unsent

/** A plan of REMINDER's trip leaving later by some minutes, with as much more of a heads-up, so the Worker's asked to watch for it sooner, as a replan might make */
const later = (minutes: number): Reminder => ({ ...REMINDER, start: REMINDER.start + minutes * 60, headsUp: REMINDER.headsUp + minutes * 60 })

test("a reminder version 3 kept as setting, whose first set never reached the Worker, is told with the subscription the browser holds as the map loads, and a Worker that knows of none takes it", async () => {
  const old = { id: "d".repeat(22), secret: "s".repeat(43) }
  storage.put("reminders-v1", "/reminders.json", { version: 3, device: old, reminders: [{ ...REMINDER, state: "setting" }] })
  const page = await tab()
  // Sent twice, as the queue first hears who it is and where its numbers stand, and decided once
  const setting = { id: "r1", watch: watchOf(REMINDER), subscription: SUBSCRIPTION }
  expect(sets()).toEqual([setting, setting])
  expect(decided).toEqual(["set r1"])
  expect(asked.every(({ device }) => device === old.id)).toBe(true)
  await idle()
  expect(states(page)).toEqual(["r1 set"])
  expect(subscriptionKept).toEqual(SUBSCRIPTION)
})

test("a reminder version 3 was cancelling, its watch still with the Worker, is gone at once and its cancel reaches the Worker as the map loads, while one it kept set stays set", async () => {
  const old = { id: "d".repeat(22), secret: "s".repeat(43) }
  setBefore({ id: "r1", watch: watchOf(REMINDER), subscription: SUBSCRIPTION })
  setBefore({ id: "r2", watch: watchOf(REMINDER) })
  storage.put("reminders-v1", "/reminders.json", { version: 3, device: old, reminders: [{ ...REMINDER, state: "cancelling" }, { ...REMINDER, id: "r2", state: "set" }] })
  const page = await tab()
  expect(decided).toEqual(["cancel r1"])
  expect([...watches.keys()]).toEqual(["r2"])
  await idle()
  expect(states(page)).toEqual(["r2 set"])
})

test("a page gone before the Worker's answer is kept leaves the reminder as it was, setting, and the next page tells it again and makes of the answer what the first would have", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  worker = "refusing"
  // The page is gone as the Worker answers: it never hears, and keeps nothing of it
  answered = () => {
    throw new TypeError("Failed to fetch")
  }
  await page.remind(page.ready.peek()!, { ...REMINDER, id: "r2" }).catch(() => {})
  answered = undefined
  const { document } = storage.entriesOf("reminders-v1").get("/state.json") as { document: { reminders: object, held: object } }
  expect([Object.keys(document.reminders), Object.keys(document.held)]).toEqual([["r1", "r2"], ["r2"]])
  const after = await tab()
  expect(states(after)).toEqual(["r1 set"])
  // Sent again, it's decided no more, but its refusal is said again
  expect(decided).toEqual(["set r1", "set r2"])
  expect([...watches.keys()]).toEqual(["r1"])
})

test("a refusal that arrives after a newer edit of its reminder neither drops it nor restores the plan before over it, and the newer is told and set", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  const store = await import("../../src/reminders/browser/store.mts")
  worker = "refusing"
  // As the Worker refuses the replan, another context plans the trip again, before the page hears, and the Worker takes that one
  answered = async () => {
    answered = undefined
    worker = "up"
    await store.reminders.edit(doc => store.set(doc, later(30)))
  }
  await page.replan(() => later(10))
  await idle()
  expect(await keptOf("r1")).toMatchObject({ start: later(30).start })
  expect(states(page)).toEqual(["r1 set"])
  expect(watches.get("r1")).toEqual(watchOf(later(30)))
  expect(sets().map(({ watch }) => watch)).toEqual([watchOf(REMINDER), watchOf(later(10)), watchOf(later(30))])
  // Nor is one cancelled meanwhile brought back
  worker = "refusing"
  answered = async () => {
    answered = undefined
    await store.reminders.edit(doc => store.cancelled(doc, "r1"))
  }
  await page.replan(() => later(50))
  await idle()
  expect(await keptOf("r1")).toBeUndefined()
  expect(states(page)).toEqual([])
  expect(watches.has("r1")).toBe(false)
  expect((await store.reminders.read()).reminders).toEqual({})
})

test("a refusal after an ask whose answer never came shows the plan the Worker says it took, and the two hold the same with nothing more asked", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  // The Worker takes a replan, and the page never hears
  answered = () => {
    throw new TypeError("Failed to fetch")
  }
  await page.replan(() => later(10))
  expect(watches.get("r1")).toEqual(watchOf(later(10)))
  expect(states(page)).toEqual(["r1 setting"])
  // The next plan it refuses, and that one alone: what the phone goes back to is what the Worker says it holds
  worker = "refusing"
  answered = () => {
    answered = undefined
    worker = "up"
  }
  await page.replan(() => later(20))
  await idle()
  expect(sets().map(({ watch }) => watch)).toEqual([REMINDER, later(10), later(20)].map(watchOf))
  expect(await keptOf("r1")).toMatchObject({ start: later(10).start })
  expect(states(page)).toEqual(["r1 set"])
  expect(watches.get("r1")).toEqual(watchOf(later(10)))
})

test("a Worker that's forgotten the device, its object started over, is told again of what the phone still wants as the map next loads, with the subscription", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, REMINDER)
  worker = "down"
  await page.replan(() => later(10))
  expect(states(page)).toEqual(["r1 setting"])
  watches = new Map()
  proposers = {}
  subscriptionKept = undefined
  worker = "up"
  const again = await tab()
  expect(sets().at(-1)).toEqual({ id: "r1", watch: watchOf(later(10)), subscription: SUBSCRIPTION })
  expect(states(again)).toEqual(["r1 set"])
  expect(watches.get("r1")).toEqual(watchOf(later(10)))
})

test("a sync with no subscription keeps the last one given, so what's sent again after a failure still carries it", async () => {
  vi.resetModules()
  const store = await import("../../src/reminders/browser/store.mts")
  worker = "down"
  await expect(store.sync(SUBSCRIPTION)).rejects.toThrow("Couldn't reach notunh.")
  worker = "up"
  await store.sync()
  expect(asked.map(({ args: [, subscription] }) => subscription)).toEqual([SUBSCRIPTION, SUBSCRIPTION])
})

test("each sync hears how its own exchange went: not one that was under way when it was asked, nor one after", async () => {
  vi.resetModules()
  const store = await import("../../src/reminders/browser/store.mts")
  await store.sync(SUBSCRIPTION)
  let release!: () => void
  const held = new Promise<void>(resolve => release = resolve)
  answered = async () => {
    await held
    throw new TypeError("Failed to fetch")
  }
  // Asked while the first is waiting on the Worker, which fails it: the second's own exchange goes next, and is answered
  const first = store.sync()
  await idle()
  const second = store.sync()
  answered = undefined
  release()
  await expect(first).rejects.toThrow("Couldn't reach notunh.")
  expect((await second).pending).toEqual({})
  expect(asked.filter(({ name }) => name === "reminders")).toHaveLength(3)
})

test("the service worker's telling makes of a refusal what a page's does, with no page running", async () => {
  const page = await tab()
  await page.remind(page.ready.peek()!, { ...REMINDER, id: "r2" })
  worker = "down"
  await page.remind(page.ready.peek()!, REMINDER)
  expect(states(page).sort()).toEqual(["r1 setting", "r2 set"])
  worker = "refusing"
  const sw = await serviceWorker()
  await sw.push(pushOf({ v: WAKE_VERSION, reminder: "r2", kind: "due", seen: { time: NOW + 900, band: 60, isLive: true, status: "coming" }, at: NOW }))
  const store = await import("../../src/reminders/browser/store.mts")
  expect(Object.keys((await store.reminders.read()).reminders)).toEqual(["r2"])
  await idle()
  expect(states(page)).toEqual(["r2 set"])
})

//#endregion
