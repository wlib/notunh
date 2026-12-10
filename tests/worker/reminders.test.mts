import { expect, vi, beforeEach, afterEach } from "vitest"
import { test, fc } from "@fast-check/vitest"
import { DatabaseSync } from "node:sqlite"
import { api, app } from "../../worker/api.mts"
import { FORGET_MS, MAX_REMINDERS, Reminders, SITE_RETRY_MS, WINDOW_MS } from "../../worker/reminders.mts"
import { samples } from "../../worker/schema.mts"
import { inserts } from "../../worker/rows.mts"
import { FURTHEST, FURTHEST_FIXED, GONE, LATEST, MAX_PUSHES, MAX_TRIES, MIN_CHECK, type Watch, type Watched, Wake } from "../../src/reminders/watch.mts"
import { emptyModel } from "../../src/transit/models/model.mts"
import { gzipJson } from "../../src/shared/json.mts"
import type { Env } from "../../worker/env.mts"
import { d1 } from "./d1.mts"
import { durableNamespace } from "./durable.mts"
import { browser, vapidKeys } from "./webpush.mts"
import * as recording from "../map/fixtures/recording.mts"
import * as v from "valibot"

// The recording's samples, stored as the crons store them, with its route 3 bus on its way to Thompson Hall (stop
// 209), due at 18:31 UTC and leaving at 18:40
const { recordedData: feed, recordedRows: rows } = recording
const NOW = Date.UTC(2026, 9, 7, 18, 18)
const DEVICE = "device-aaaaaaaaaaaaaaaa"
const SECRET = "secret-bbbbbbbbbbbbbbbb"
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc"
const ID = "reminder-cccccccccccccc"
const WATCH: Watch = { at: 1791397860, lead: 600, run: { stop: "209", route: "3", trip: "3B FULL_T04" } }
const LEFT = 1791398421

let env: Env
let objects: ReturnType<typeof durableNamespace<Reminders>>
let phone: Awaited<ReturnType<typeof browser>>
/** Whether the site's timetable and model can be read */
let siteDown: boolean
/** Something to do while the samples are being read, or while the push service is asked, as another request of the object */
let meanwhile: (() => unknown) | undefined
let pushing: (() => unknown) | undefined
/** What reaches the push service, at which endpoints, and what it answers, or never, as to an object evicted meanwhile */
let pushed: string[]
let pushedTo: string[]
let pushStatus: number | "never"
let retryAfter: string | undefined

/** A procedure (worker/api.mts) called as a device by its secret, or as none without one */
const call = (name: keyof typeof api, args: unknown[], secret?: string, headers: Record<string, string> = {}, device = DEVICE) =>
  app.fetch(new Request(`https://notunh.app/api/${name}`, {
    method:  "POST",
    headers: { "content-type": "application/json", ...secret ? { authorization: `Bearer ${device}.${secret}` } : {}, ...headers },
    body:    JSON.stringify(args)
  }), env)

/** The last number each device's queue gave a command */
const numbers = new Map<string, number>()

/**
 * Commands sent as a phone syncs them (src/reminders/browser/store.mts), as they are, so the object's own rules are
 * what's tried: each numbered on from the device's last, with the subscription one names sent beside them
 * @returns 204 for each one accepted, else why it was refused, or why or the status the procedure was refused with
 */
const sync = async (intents: { action: string, args: unknown }[], given: string | null = SECRET, headers: Record<string, string> = {}, device = DEVICE) => {
  const secret = given ?? undefined
  const subscription = intents.map(({ args }) => (Object(args) as { subscription?: unknown }).subscription).find(found => found !== undefined)
  const acked = numbers.get(device) ?? 0
  const proposals = intents.map(({ action, args }, i) => {
    const { subscription: _, ...rest } = Object(args) as Record<string, unknown>
    return { n: acked + 1 + i, command: action === "cancel" ? { kind: "cancel", id: args } : { kind: action, ...rest } }
  })
  numbers.set(device, acked + proposals.length)
  const answer = await call("reminders", [{ as: device, acked, proposals }, ...subscription === undefined ? [] : [subscription]], secret, headers, device)
  // The procedure's own words, where its schema refused what was sent
  if (!answer.ok)
    return [answer.status === 400 ? await answer.text() : answer.status]
  const { refused = {} } = await answer.json() as { refused?: Record<number, string> }
  return proposals.map(({ n }) => refused[n] ?? 204)
}

const setReminder = async (id: string, watch: object = WATCH, secret: string | null = SECRET, endpoint = ENDPOINT, headers: Record<string, string> = {}) =>
  (await sync([{ action: "set", args: { id, watch, subscription: { endpoint, keys: phone.keys } } }], secret, headers))[0]

/** A watch set as a phone proposes it, as it is, so the object's own rules are what's tried */
const set = async (setting: object, secret: string | null = SECRET, headers: Record<string, string> = {}) =>
  (await sync([{ action: "set", args: setting }], secret, headers))[0]

const cancelReminder = async (id: string, secret: string | null = SECRET, headers: Record<string, string> = {}, device = DEVICE) =>
  (await sync([{ action: "cancel", args: id }], secret, headers, device))[0]

/** The device as its object keeps it, or none once it's forgotten */
const known = () =>
  device().state.rows("device")[0] as { secret: string, endpoint: string, touched: number } | undefined

/** Each watch as the object keeps it going on, by id */
const watched = () =>
  (device().state.rows("reminders") as { id: string, state: string }[]).map(({ id, state }) => ({ id, ...JSON.parse(state) as Watched }))

const device = () => objects.objectOf(DEVICE)
const wakes = () => pushed.map(json => v.parse(Wake, JSON.parse(json)))

/** Runs the device's alarm at its time, as Cloudflare would */
const fire = async () => {
  const at = device().state.alarm()!
  vi.setSystemTime(Math.max(at, Date.now()))
  await device().object.alarm!()
  return at
}

/** The built site's map page and data files, as the object reads them, or nothing at all */
const ASSETS = {
  fetch: async (input: string | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input)
    if (siteDown)
      return new Response("", { status: 503 })
    if (pathname === "/map/")
      return new Response(`<html><head><link rel="data" href="/assets/gtfs-x.json" data-name="gtfs" /><link rel="data" href="/assets/model-x.json" data-name="model" /></head></html>`)
    if (pathname === "/assets/gtfs-x.json")
      return Response.json(feed)
    if (pathname === "/assets/model-x.json")
      return Response.json(emptyModel())
    return new Response("", { status: 404 })
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  phone = await browser()
  const vapid = await vapidKeys()
  const DB = d1()
  await DB.batch(inserts(DB, samples, await Promise.all(rows.map(async ({ source, at, body }) => ({ source, at, body: await gzipJson(body) })))))
  objects = durableNamespace(state => new Reminders(state, env))
  env = { DB, ASSETS, REMINDERS: objects.namespace, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey } as unknown as Env
  siteDown = false
  numbers.clear()
  meanwhile = undefined
  pushing = undefined
  pushed = []
  pushedTo = []
  pushStatus = 201
  retryAfter = undefined
  const original = DB.prepare.bind(DB)
  DB.prepare = ((query: string) => {
    const statement = original(query)
    if (!query.startsWith("select source, at, body from samples"))
      return statement
    // Another ask of the object may come while the samples are read
    const bound = statement.bind.bind(statement)
    statement.bind = (...values: unknown[]) => {
      const prepared = bound(...values)
      const all = prepared.all.bind(prepared)
      prepared.all = async () => (await meanwhile?.(), all())
      return prepared
    }
    return statement
  }) as typeof DB.prepare
  vi.stubGlobal("fetch", async (input: Request | string) => {
    const request = input instanceof Request ? input : new Request(input)
    expect(request.headers.get("urgency")).toBe("high")
    expect(request.headers.get("topic")).toBe(ID)
    pushedTo.push(request.url)
    pushed.push(await phone.decrypt(new Uint8Array(await request.arrayBuffer())))
    await pushing?.()
    if (pushStatus === "never")
      return new Promise<Response>(() => {})
    return new Response(null, { status: pushStatus, headers: retryAfter ? { "retry-after": retryAfter } : {} })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test("a run is forecast from the Worker's own samples as its time nears, the phone is woken once its bus could leave within the lead, and the bus going by ends it", async () => {
  expect(await setReminder(ID)).toBe(204)
  // The Worker keeps the run, the stop, the lead, and the subscription: nothing of where the trip goes
  expect(watched()).toEqual([{ id: ID, ...WATCH, pushes: 0, next: NOW / 1000 }])
  expect(watched()).toMatchObject([{ id: ID, ...WATCH }])
  const checks: number[] = []
  while (device().state.alarm()! < NOW + 3600_000 && watched().length && checks.length < 100)
    checks.push(await fire())
  const [wake] = wakes()
  expect(wake.kind).toBe("due")
  // Its bus was followed on the trip, and foretold within minutes of when it left
  expect(wake.seen).toMatchObject({ status: "coming", isLive: true })
  expect(Math.abs(wake.seen.time - LEFT)).toBeLessThan(600)
  expect(wake.seen.band).toBeGreaterThanOrEqual(30)
  // Woken the lead before the bus could leave to within a check, followed until it went by, and checked on few times in all
  expect(wake.seen.time - wake.seen.band - wake.at).toBeLessThanOrEqual(WATCH.lead)
  expect(wakes().length).toBeLessThanOrEqual(3)
  expect(pushedTo.every(url => url === ENDPOINT)).toBe(true)
  expect(checks.length).toBeLessThan(50)
  expect(checks.at(-1)! / 1000).toBeGreaterThan(LEFT)
  expect(watched()).toEqual([])
  // Kept, with nothing to check, until it's gone unused for a while
  expect(device().state.alarm()).toBe(checks.at(-1)! + FORGET_MS)
  await fire()
  expect(known()).toBeUndefined()
})

test("with the site's timetable and model out of reach, the run is due as scheduled, and the phone is still woken", async () => {
  siteDown = true
  await setReminder(ID)
  while (device().state.alarm()! < NOW + 3600_000 && watched().length)
    await fire()
  expect(wakes().map(({ kind }) => kind)).toEqual(["due"])
  expect(wakes()[0].seen).toMatchObject({ time: WATCH.at, isLive: false, status: "coming" })
})

test("the site is looked for again soon after it couldn't be read, and the last read stands while it can't be", async () => {
  // A short lead, so the first check, going by the timetable alone, doesn't wake the phone yet
  const soon = { ...WATCH, lead: 60 }
  siteDown = true
  await setReminder(ID, soon)
  await fire()
  siteDown = false
  expect(device().state.alarm()! - Date.now()).toBeGreaterThanOrEqual(SITE_RETRY_MS)
  while (!pushed.length)
    await fire()
  expect(wakes()[0].seen.isLive).toBe(true)
  // Read once, the site is kept through outages
  objects.objects.clear()
  pushed = []
  vi.setSystemTime(NOW)
  await setReminder(ID, soon)
  await fire()
  siteDown = true
  while (!pushed.length)
    await fire()
  expect(wakes()[0].seen.isLive).toBe(true)
})

test("whatever the samples say, each check sets the alarm ahead, and the phone is told at most three times", async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.record({ ahead: fc.integer({ min: -600, max: 1800 }), siteDown: fc.boolean() }), { minLength: 1, maxLength: 40 }),
    async story => {
      vi.setSystemTime(NOW)
      objects.objects.clear()
      pushed = []
      await setReminder(ID, { ...WATCH, at: NOW / 1000 + 600 + story[0].ahead })
      for (const step of story) {
        if (device().state.alarm() === null || watched().length === 0)
          break
        siteDown = step.siteDown
        const before = Date.now()
        await fire()
        expect(device().state.alarm()!).toBeGreaterThan(Math.max(before, Date.now()) - 1)
      }
      expect(pushed.length).toBeLessThanOrEqual(3)
    }
  ), { numRuns: 10 })
}, 60_000)

test("a push the service refuses for good forgets the device, and one it can't take now is tried again after the wait it asks for, else a doubling one", async () => {
  siteDown = true
  await setReminder(ID)
  // The bus is within the lead
  vi.setSystemTime((WATCH.at - 300) * 1000)
  pushStatus = 503
  await fire()
  expect(pushed).toHaveLength(1)
  expect(watched()).toHaveLength(1)
  expect(device().state.alarm()).toBe((WATCH.at - 300 + MIN_CHECK) * 1000)
  retryAfter = "90"
  await fire()
  expect(device().state.alarm()).toBe((WATCH.at - 300 + MIN_CHECK + 90) * 1000)
  retryAfter = undefined
  await fire()
  expect(device().state.alarm()).toBe((WATCH.at - 300 + MIN_CHECK + 90 + 4 * MIN_CHECK) * 1000)
  pushStatus = 410
  await fire()
  expect(pushed).toHaveLength(4)
  expect(known()).toBeUndefined()
  expect(device().state.alarm()).toBeNull()
})

test("a subscription replaced while an old push is on its way, which the service then says is gone, is kept, with its watch", async () => {
  siteDown = true
  await setReminder(ID)
  vi.setSystemTime((WATCH.at - 300) * 1000)
  const newer = "https://web.push.apple.com/newer"
  const later = { ...WATCH, at: WATCH.at + 1800 }
  pushing = () => setReminder(ID, later, SECRET, newer)
  pushStatus = 410
  await fire()
  expect(pushedTo).toEqual([ENDPOINT])
  expect(known()!.endpoint).toBe(newer)
  expect(watched()[0]).toMatchObject({ ...later, pushes: 0 })
  // Gone at the endpoint the device is at now, it's forgotten
  pushing = undefined
  vi.setSystemTime((later.at - 300) * 1000)
  await fire()
  expect(pushedTo).toEqual([ENDPOINT, newer])
  expect(known()).toBeUndefined()
})

test("an object evicted between making a push and sending it delivers the push when it's next run, and no push is made twice", async () => {
  siteDown = true
  await setReminder(ID)
  vi.setSystemTime((WATCH.at - 300) * 1000)
  pushStatus = "never"
  void device().object.alarm!()
  await vi.waitFor(() => expect(pushed).toHaveLength(1))
  expect(watched()[0]).toMatchObject({ pushes: 1, owed: { wake: { kind: "due" }, tries: 0 } })
  objects.restart(DEVICE)
  pushStatus = 201
  await device().object.alarm!()
  expect(pushed).toHaveLength(2)
  expect(pushed[1]).toBe(pushed[0])
  expect(watched()[0]).toMatchObject({ pushes: 1 })
  expect(watched()[0].owed).toBeUndefined()
  while (watched().length)
    await fire()
  expect(wakes().map(({ kind }) => kind)).toEqual(["due", "due"])
})

test("only so many reminders a minute are set from one address, where the Rate Limiting binding is bound", async () => {
  const counts = new Map<string, number>()
  env.RATE_LIMIT = { limit: async ({ key }) => ({ success: (counts.set(key, (counts.get(key) ?? 0) + 1).get(key) ?? 0) <= 2 }) }
  const from = (address: string) => setReminder(ID, WATCH, SECRET, ENDPOINT, { "cf-connecting-ip": address })
  expect(await from("1.1.1.1")).toBe(204)
  expect(await from("1.1.1.1")).toBe(204)
  expect(await from("1.1.1.1")).toBe(429)
  expect(await from("2.2.2.2")).toBe(204)
  // Only setting is bounded: cancelling, and syncing with nothing to set, aren't
  expect(await cancelReminder(ID, SECRET, { "cf-connecting-ip": "1.1.1.1" })).toBe(204)
})

test("a push service that never takes a push is given up on after a few tries, whatever the run does, and the watch ends", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: -300, max: 1800 }), fc.boolean(), fc.constantFrom(429, 500, 503), async (ahead, isSiteDown, status) => {
    vi.setSystemTime(NOW)
    objects.objects.clear()
    pushed = []
    siteDown = isSiteDown
    pushStatus = status
    await setReminder(ID, { ...WATCH, at: NOW / 1000 + 600 + ahead })
    let fires = 0
    while (watched().length && device().state.alarm()! < NOW + (LATEST + 7200) * 1000) {
      await fire()
      expect(++fires).toBeLessThan(200)
    }
    expect(watched()).toEqual([])
    expect(pushed.length).toBeLessThanOrEqual(MAX_PUSHES * (MAX_TRIES + 1))
  }), { numRuns: 10 })
}, 60_000)

test("a device forgotten on a warm object can set a reminder again, and asking an unknown device to forget or cancel is done and leaves nothing behind: no row, no table, no alarm, whatever secret it's asked with", async () => {
  await setReminder(ID)
  expect((await call("forgetDevice", [], SECRET)).status).toBe(204)
  expect(known()).toBeUndefined()
  expect(await setReminder(ID)).toBe(204)
  expect(watched()).toHaveLength(1)
  const other = "device-ffffffffffffffff"
  expect((await call("forgetDevice", [], SECRET, {}, other)).status).toBe(204)
  expect(await cancelReminder(ID, SECRET, {}, other)).toBe(204)
  expect(await cancelReminder(ID, "someone-else-entirely", {}, other)).toBe(204)
  expect(objects.objectOf(other).state.rows("sqlite_master")).toEqual([])
  expect(objects.objectOf(other).state.alarm()).toBeNull()
})

test("the samples are read by the table's key, not by reading it through", () => {
  const plan = (env.DB as unknown as { sqlite: { prepare(sql: string): { all(...values: unknown[]): { detail: string }[] } } }).sqlite
    .prepare("explain query plan select source, at, body from samples where source in ('buses', 'predictions') and at > ? order by at").all(NOW - WINDOW_MS)
  expect(plan.map(({ detail }) => detail).join(" ")).toMatch(/USING (PRIMARY KEY|INDEX)/)
  expect(plan.map(({ detail }) => detail).join(" ")).not.toContain("SCAN")
})

test("a reminder replaced or cancelled while the samples are being read is left as the phone left it", async () => {
  await setReminder(ID)
  vi.setSystemTime((WATCH.at - 300) * 1000)
  const later = { ...WATCH, at: WATCH.at + 7200 }
  meanwhile = () => setReminder(ID, later)
  await fire()
  expect(pushed).toEqual([])
  expect(watched()[0]).toMatchObject(later)
  meanwhile = () => cancelReminder(ID)
  await fire()
  expect(pushed).toEqual([])
  expect(watched()).toEqual([])
  expect(device().state.alarm()).toBe(Date.now() + FORGET_MS)
})

test("a device's reminders are its own: changed or cancelled only with its secret, at most ten, forgotten when asked, and offered only where set up", async () => {
  expect(await (await call("pushKey", [])).json()).toEqual({ key: env.VAPID_PUBLIC_KEY })
  expect(await setReminder(ID)).toBe(204)
  expect(await setReminder("reminder-dddddddddddddd", WATCH, "someone-else-entirely")).toBe(403)
  expect(await cancelReminder(ID, "someone-else-entirely")).toBe(403)
  expect(await cancelReminder(ID, null)).toBe(401)
  for (let i = 1; i < MAX_REMINDERS; i++)
    expect(await setReminder(`reminder-${String(i).padStart(14, "0")}`)).toBe(204)
  expect(await setReminder("reminder-eeeeeeeeeeeeee")).toBe(`At most ${MAX_REMINDERS} reminders at once`)
  // Set again, one already set is within the bound
  expect(await setReminder(ID, { ...WATCH, lead: 900 })).toBe(204)
  expect(await cancelReminder(ID)).toBe(204)
  expect(watched()).toHaveLength(MAX_REMINDERS - 1)
  expect((await call("forgetDevice", [], SECRET)).status).toBe(204)
  expect(known()).toBeUndefined()
  expect(device().state.alarm()).toBeNull()
  env = { ...env, VAPID_PRIVATE_KEY: undefined }
  expect((await call("pushKey", [])).status).toBe(404)
  expect(await setReminder(ID)).toBe(404)
})

test("only a push service's address is taken, and a watch must be a run still to come at a stop, and a lead, each denied with why", async () => {
  const bad = async (subscription: object, watch: object = WATCH) =>
    set({ id: ID, watch, subscription })
  const isDenied = (answer: unknown) => typeof answer === "string" && answer.length > 0
  for (const endpoint of ["http://fcm.googleapis.com/x", "https://example.com/push", "https://fcm.googleapis.com.example.com/x", "https://169.254.169.254/"])
    expect(isDenied(await bad({ endpoint, keys: phone.keys }))).toBe(true)
  const apple = { endpoint: "https://web.push.apple.com/abc", keys: phone.keys }
  expect(isDenied(await bad({ ...apple, keys: { p256dh: "not base64!", auth: "x" } }))).toBe(true)
  expect(isDenied(await bad(apple, { ...WATCH, lead: 30 }))).toBe(true)
  expect(isDenied(await bad(apple, { at: WATCH.at, run: { stop: "209", route: "3" }, lead: 600 }))).toBe(true)
  expect(await bad(apple, { ...WATCH, at: NOW / 1000 - GONE - 1 })).toBe("The time has gone")
  expect(await bad(apple, { ...WATCH, at: NOW / 1000 + FURTHEST + 60 })).toBe("Too far ahead")
  // A watch on no run, as a class's next meeting after a break, may be further ahead, but not past its own horizon
  expect(await bad(apple, { at: NOW / 1000 + FURTHEST_FIXED + 60, lead: 600 })).toBe("Too far ahead")
  expect(await bad(apple, { at: NOW / 1000 + FURTHEST + 3600, lead: 600 })).toBe(204)
  expect(isDenied(await bad(apple, { ...WATCH, at: WATCH.at + 0.5 }))).toBe(true)
  expect(isDenied(await bad(apple, { lead: 600 }))).toBe(true)
  expect(await bad(apple, { at: NOW / 1000 - GONE - 1, lead: 600 })).toBe("The time has gone")
  expect(isDenied(await bad({ ...apple, endpoint: `https://web.push.apple.com/${"a".repeat(2000)}` }))).toBe(true)
  expect(await set({ id: ID, watch: WATCH, subscription: apple }, null)).toBe(401)
  expect(await bad(apple)).toBe(204)
  // An id that isn't one a phone makes is refused before the object is asked
  expect(isDenied(await set({ id: "not an id", watch: WATCH, subscription: apple }))).toBe(true)
  expect(isDenied(await cancelReminder("not an id"))).toBe(true)
})

/** The tables an object keeps, by name */
const tables = () =>
  device().state.rows("sqlite_master").flatMap(({ name, type }) => type === "table" ? [name as string] : []).sort()

test("a watch kept from before watches had a time is dropped when the object next runs, and leaves the rest be", async () => {
  await setReminder(ID)
  device().state.state.storage.sql.exec("insert into reminders (id, next, stamp, state) values (?, ?, ?, ?)", "old", NOW, "s", JSON.stringify({ stop: "209", route: "3", trip: "3B FULL_T04", scheduled: WATCH.at, lead: 600, pushes: 0, next: NOW / 1000 }))
  expect(device().state.rows("reminders")).toHaveLength(2)
  await fire()
  expect(device().state.rows("reminders").map(({ id }) => id)).toEqual([ID])
  expect(device().state.alarm()).toBeGreaterThan(NOW)
})

test("a watch on no run is set with its time alone, checked once more at its wake, and pushed at its time less its lead, naming the watch, with nothing forecast or read", async () => {
  const fixed: Watch = { at: NOW / 1000 + 1800, lead: 300 }
  expect(await setReminder(ID, fixed)).toBe(204)
  expect(watched()).toEqual([{ id: ID, ...fixed, pushes: 0, next: NOW / 1000 }])
  // Nothing to forecast, so neither the site nor the samples are read
  siteDown = true
  let reads = 0
  meanwhile = () => reads++
  const checks: number[] = []
  while (watched().length && checks.length < 10)
    checks.push(await fire())
  expect(checks).toEqual([NOW, (fixed.at - fixed.lead) * 1000])
  expect(reads).toBe(0)
  expect(wakes()).toEqual([{ v: 1, reminder: ID, kind: "due", seen: { time: fixed.at, band: 0, isLive: false, status: "coming" }, at: fixed.at - fixed.lead, for: fixed.at }])
  expect(watched()).toEqual([])
})

test("a watch set again on the same run, as the phone plans its trip afresh, goes on as told, so the phone isn't woken twice for one bus, and on another run starts afresh", async () => {
  await setReminder(ID)
  while (!pushed.length && watched().length)
    await fire()
  expect(wakes().map(({ kind }) => kind)).toEqual(["due"])
  const state = () => watched()[0] as { pushes: number, told?: unknown }
  const { told } = state()
  expect(told).toBeDefined()
  // The lead moved as the trip was planned again: the same run, so told stays
  expect(await setReminder(ID, { ...WATCH, lead: 900 })).toBe(204)
  expect(state()).toMatchObject({ lead: 900, pushes: 1, told })
  while (device().state.alarm()! < (LEFT + GONE + 60) * 1000 && watched().length)
    await fire()
  expect(wakes().filter(({ kind }) => kind === "due")).toHaveLength(1)
  // Another run: a fresh watch, to be told of anew
  await setReminder(ID, { ...WATCH, at: WATCH.at + 1800 })
  expect(state()).toMatchObject({ pushes: 0 })
  expect(state().told).toBeUndefined()
})

//#region What a deploy meets: the objects as they are, and what's under way in them

/** An object of before: its tables, the device by this test's secret, and its rows, each a watch as it went on */
const before = async (rows: Record<string, unknown>) => {
  const { sql } = device().state.state.storage
  sql.exec(`
    create table device (id integer primary key check (id = 1), secret text not null, endpoint text not null, p256dh text not null, auth text not null, touched integer not null);
    create table reminders (id text primary key, next integer, stamp text not null, state text not null);
  `)
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SECRET)))].map(byte => byte.toString(16).padStart(2, "0")).join("")
  sql.exec("insert into device (id, secret, endpoint, p256dh, auth, touched) values (1, ?, ?, ?, ?, ?)", hash, ENDPOINT, phone.keys.p256dh, phone.keys.auth, NOW - 60_000)
  for (const [id, state] of Object.entries(rows))
    sql.exec("insert into reminders (id, next, stamp, state) values (?, ?, ?, ?)", id, NOW, `stamp-${id}`, typeof state === "string" ? state : JSON.stringify(state))
}

test("an object of nothing takes a device's first watch only with a subscription to push to, and leaves nothing behind where it has none; after, a watch may come without one, as one moved on by a push does, and the one kept stands", async () => {
  expect(tables()).toEqual([])
  expect(await set({ id: ID, watch: WATCH })).toBe("No subscription to push to")
  expect(tables()).toEqual([])
  expect(device().state.alarm()).toBeNull()
  expect(await setReminder(ID)).toBe(204)
  expect(await set({ id: "again", watch: WATCH })).toBe(204)
  expect(known()!.endpoint).toBe(ENDPOINT)
  expect(watched().map(({ id }) => id).sort()).toEqual([ID, "again"].sort())
})

test.prop([fc.array(fc.record({ id: fc.constantFrom("r1", "r2", "r3"), lead: fc.constantFrom(300, 600), later: fc.nat(3), isCancel: fc.boolean(), times: fc.integer({ min: 1, max: 3 }) }), { maxLength: 12 })], { numRuns: 25 })(
  "whatever a phone asks, asking it again, as when the answer never came, changes nothing: the object keeps the same watches, going on as they were, and the same alarm",
  async asks => {
    objects = durableNamespace(state => new Reminders(state, env))
    env = { ...env, REMINDERS: objects.namespace }
    /** What the object keeps, but for each setting's stamp, which only says which setting a check began under */
    const state = () => ({ watched: watched().sort((a, b) => a.id.localeCompare(b.id)), alarm: device().state.alarm(), device: known() })
    for (const { id, lead, later, isCancel, times } of asks) {
      const ask = () => isCancel ? cancelReminder(id) : setReminder(id, { ...WATCH, lead, at: WATCH.at + later * 3600 })
      const first = await ask()
      const after = state()
      for (let again = 1; again < times; again++) {
        expect(await ask()).toBe(first)
        expect(state()).toEqual(after)
      }
    }
  }
)

test("an object evicted after a set's receipt, before its push was even made, pushes it once at its time", async () => {
  siteDown = true
  expect(await setReminder(ID)).toBe(204)
  objects.restart(DEVICE)
  vi.setSystemTime((WATCH.at - 300) * 1000)
  await fire()
  expect(wakes().map(({ kind }) => kind)).toEqual(["due"])
  objects.restart(DEVICE)
  await fire()
  expect(wakes().map(({ kind }) => kind)).toEqual(["due"])
})

//#endregion

test("a sync sent again is decided once: the watch isn't set anew, the refusal is said again until the phone has it, and a phone whose queue starts over is told so before anything is decided", async () => {
  const subscription = { endpoint: ENDPOINT, keys: phone.keys }
  const sent = { as: DEVICE, acked: 0, proposals: [{ n: 1, command: { kind: "set", id: ID, watch: WATCH } }, { n: 2, command: { kind: "set", id: "late", watch: { ...WATCH, at: NOW / 1000 - GONE - 1 } } }] }
  const ask = async (asked: object) =>
    await (await call("reminders", [asked, subscription], SECRET)).json() as { state: Record<string, Watch>, v: number, as: string, through: number, refused: Record<number, string> }
  const first = await ask(sent)
  expect(first).toMatchObject({ state: { [ID]: WATCH }, as: DEVICE, through: 2, refused: { 2: "The time has gone" } })
  const [{ stamp }] = device().state.rows("reminders") as { stamp: string }[]
  // The answer was lost, so the phone sends the same again: nothing is done twice, and it hears the same, as of now
  expect({ ...await ask(sent), v: first.v }).toEqual(first)
  expect((device().state.rows("reminders") as { stamp: string }[])[0].stamp).toBe(stamp)
  // Once it says it has the answer, the reason is kept no longer
  expect((await ask({ as: DEVICE, acked: 2, proposals: [] })).refused).toEqual({})
  expect(device().state.kept("proposer")).toEqual({ through: 2, refused: {} })
  // The phone's storage is lost and its device taken back from the cookie: its queue numbers from 1 again, and
  // says nobody. Nothing of it is decided, least of all taken as decided already, until it has heard where it stands
  const again = await ask({ acked: 0, proposals: [{ n: 1, command: { kind: "cancel", id: ID } }] })
  expect(again).toMatchObject({ state: { [ID]: WATCH }, as: DEVICE, through: 2 })
  expect((await ask({ as: DEVICE, acked: 2, proposals: [{ n: 3, command: { kind: "cancel", id: ID } }] })).state).toEqual({})
  // A page of a version before sets one watch alone, as the object's own change, refused in words
  expect((await call("remindOnce", [{ kind: "set", id: "old", watch: WATCH }], SECRET)).status).toBe(204)
  const refused = await call("remindOnce", [{ kind: "set", id: "older", watch: { ...WATCH, at: NOW / 1000 - GONE - 1 } }], SECRET)
  expect([refused.status, await refused.text()]).toEqual([400, "The time has gone"])
})

test("an object made before proposals were numbered, its tables as they were, decides a phone's first sync and keeps its watches going on", async () => {
  const { sql } = device().state.state.storage
  sql.exec(`
    create table device (id integer primary key check (id = 1), secret text not null, endpoint text not null, p256dh text not null, auth text not null, touched integer not null);
    create table reminders (id text primary key, next integer, stamp text not null, state text not null);
  `)
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SECRET)))].map(byte => byte.toString(16).padStart(2, "0")).join("")
  sql.exec("insert into device (id, secret, endpoint, p256dh, auth, touched) values (1, ?, ?, ?, ?, ?)", hash, ENDPOINT, phone.keys.p256dh, phone.keys.auth, NOW - 60_000)
  sql.exec("insert into reminders (id, next, stamp, state) values (?, ?, ?, ?)", "kept", NOW, "stamp-kept", JSON.stringify({ ...WATCH, next: NOW / 1000, pushes: 0 }))
  // A phone of before never numbered anything, so its queue, made of what it kept, is told where it stands first
  const answer = await (await call("reminders", [{ acked: 0, proposals: [{ n: 1, command: { kind: "set", id: ID, watch: WATCH } }] }], SECRET)).json() as { state: Record<string, Watch>, as: string, through: number }
  expect(answer).toMatchObject({ state: { kept: WATCH }, as: DEVICE, through: 0 })
  expect(await sync([{ action: "set", args: { id: ID, watch: WATCH } }])).toEqual([204])
  expect(watched().map(({ id }) => id).sort()).toEqual(["kept", ID])
})

test("each change of the watches is answered as later than the last, even where the object wakes on a machine whose clock reads behind", async () => {
  const subscription = { endpoint: ENDPOINT, keys: phone.keys }
  const ask = async (asked: object) =>
    await (await call("reminders", [asked, subscription], SECRET)).json() as { state: Record<string, Watch>, v: number }
  const first = await ask({ as: DEVICE, acked: 0, proposals: [{ n: 1, command: { kind: "set", id: ID, watch: WATCH } }] })
  vi.setSystemTime(NOW - 10_000)
  const second = await ask({ as: DEVICE, acked: 1, proposals: [{ n: 2, command: { kind: "cancel", id: ID } }] })
  expect(second.state).toEqual({})
  expect(second.v).toBeGreaterThan(first.v)
})
