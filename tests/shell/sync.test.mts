// A browser's side of keeping your things with the Worker (src/shell/sync.mts): each browser here is the modules
// loaded afresh over storage of its own, with a clock that may be ahead or behind, and the Worker answers its `state`
// procedure as worker/social.mts does, merging what's sent into what it keeps by its own clock (absorbedByVersion in
// src/shared/sync.mts, over bruh/merge's `absorbed`, whose laws are bruh's own tests). These are that the page follows
// them: that browsers and tabs converge, that a write is shown at once and never lost, storage or no storage, that
// what's to send is bounded, that what a browser kept before is made its document, that tabs share one and may ask at
// once, and that browsers and tabs on code of different releases, each with its own format of a key
// (src/shared/format.mts), never write over what newer code wrote, and hold it whole without reading it

import { expect, vi, afterEach } from "vitest"
import { test, fc } from "@fast-check/vitest"
import { flush } from "bruh/reactive"
import * as v from "valibot"
import type { Device as Things, Entries } from "bruh/merge"
import { type Key, MAX_BYTES, SYNCED, SentEntries, absorbedByVersion } from "../../src/shared/sync.mts"
import { type Format, format, read, readKept, versionOf } from "../../src/shared/format.mts"
import { PREFS } from "../../src/shell/sync.mts"
import { CACHE } from "../../src/reminders/browser/store.mts"
import { browserStorage } from "../reminders/browser.mts"

const NOON = Date.UTC(2026, 9, 7, 16)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Asked = { device: string, secret: string | null, sent: Entries }

/** The Worker for one person: its `state` procedure, over the person's things, and `session` for a cookie it may keep */
const openWorker = () => {
  const asked: Asked[] = []
  const worker = {
    asked,
    now:      NOON,
    isDown:   false,
    /** The person's things, as kept */
    kept:     {} as Entries,
    /** The device and secret its cookie keeps, if any */
    cookie:   undefined as { device: string, secret: string } | undefined,
    /** Something to do once it's answered, before the page hears */
    answered: undefined as (() => unknown) | undefined
  }
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(input, "https://notunh.app")
    if (pathname === "/api/session")
      return worker.cookie ? Response.json(worker.cookie) : new Response(null, { status: 204 })
    expect(pathname).toBe("/api/state")
    const [sent, at] = JSON.parse(init.body as string) as [Entries, number]
    // An answer takes a moment, as the network does
    await Promise.resolve()
    if (worker.isDown)
      throw new TypeError("Failed to fetch")
    if (!v.is(SentEntries, sent))
      return new Response(null, { status: 400 })
    const secret = new Headers(init.headers).get("authorization")
    asked.push({ device: secret?.match(/^Bearer ([\w-]+)\./)?.[1] ?? "", secret, sent })
    worker.kept = absorbedByVersion(worker.kept, sent, worker.now, at)
    const answer = Response.json(worker.kept)
    await worker.answered?.()
    worker.answered = undefined
    return answer
  })
  return worker
}

/** A browser of the person's: storage, a page and a clock of its own, and the page's modules loaded afresh over them */
const openBrowser = async (worker: ReturnType<typeof openWorker>, { skew = 0, saved = {} as Record<string, string>, isKnown = false, storage = new Map<string, string>(Object.entries(saved)), browser = browserStorage(), formats = {} as Partial<Record<Key, Format<unknown>>> } = {}) => {
  const { caches, locks, BroadcastChannel } = browser
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState })
  const window = new EventTarget()
  const globals = {
    localStorage:     { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) },
    caches,
    BroadcastChannel,
    navigator:        { locks, onLine: true },
    document:         page,
    addEventListener: window.addEventListener.bind(window),
    matchMedia:       () => ({ matches: false })
  }
  /** Makes this the browser whose page runs, at its clock's time */
  const enter = () => {
    for (const [name, value] of Object.entries(globals))
      vi.stubGlobal(name, value)
    vi.setSystemTime(worker.now + skew)
  }
  enter()
  vi.resetModules()
  const sync = await import("../../src/shell/sync.mts")
  const { device, deviceKept } = await import("../../src/reminders/browser/store.mts")
  // One the Worker knows already, as a device linked to the person is, asks even with nothing to send
  if (isKnown)
    await device()
  const values = Object.fromEntries(SYNCED.map(key => [key, sync.synced(key, formats[key] ?? (stored => stored))])) as Record<Key, ReturnType<typeof sync.synced<unknown>>>
  for (const value of Object.values(values))
    value.peek()
  await vi.advanceTimersByTimeAsync(0)
  flush()
  /** The document as kept in Cache Storage */
  const kept = () => (browser.entriesOf(CACHE).get(PREFS) as { document: Things } | undefined)?.document
  return {
    ...sync, deviceKept, values, storage, browser, window, page, kept,
    enter,
    /** Writes a key, and lets what follows run */
    write: async (key: Key, value: unknown) => {
      enter()
      await values[key].edit(() => value)
      await vi.advanceTimersByTimeAsync(0)
      flush()
    },
    /** What's kept of a key, as stored */
    stored: (key: Key): unknown => kept()?.entries[key]?.value ?? null,
    /** The keys with a write still to send */
    unsent: () => [...kept()?.unsent ?? []].sort()
  }
}

const key = fc.constantFrom(...SYNCED.slice(0, 3))

test("a large merged list still syncs in bounded requests, even if the first reply is lost", async () => {
  const worker = openWorker()
  const phone = await openBrowser(worker, { isKnown: true })
  const laptop = await openBrowser(worker, { isKnown: true })
  const key = "map-goals"
  const trips = (side: string) => Array.from({ length: 55 }, (_, i) => ({
    lat: 43.13, lon: -70.93, by: "12:00", name: side + " Department classroom " + i
  }))
  const north = trips("North")
  const south = trips("South")
  await phone.write(key, north)
  await laptop.write(key, south)
  phone.enter()
  await phone.sync()
  laptop.enter()
  await laptop.sync()
  const merged = laptop.stored(key) as typeof north
  expect(merged).toHaveLength(110)
  const remaining = merged.slice(0, -1)
  expect(JSON.stringify(remaining).length).toBeGreaterThan(MAX_BYTES)
  await laptop.write(key, remaining)
  await laptop.write("parking-permit", "commuter")
  worker.answered = () => {
    worker.answered = undefined
    throw new TypeError("Lost the reply")
  }
  await laptop.sync()
  expect(laptop.unsent()).toContain(key)
  const before = worker.asked.length
  await laptop.sync()
  const batches = worker.asked.slice(before)
  expect(batches.length).toBeGreaterThan(1)
  expect(batches.every(({ sent }) => v.is(SentEntries, sent))).toBe(true)
  expect(worker.kept[key].value).toEqual(remaining)
  expect(worker.kept["parking-permit"].value).toBe("commuter")
  expect(laptop.unsent()).toEqual([])
  phone.enter()
  await phone.sync()
  expect(phone.stored(key)).toEqual(remaining)
})

const op = fc.oneof(
  fc.record({ kind: fc.constant("write" as const), browser: fc.nat(2), key, value: fc.integer(), tick: fc.nat(5) }),
  fc.record({ kind: fc.constant("sync" as const), browser: fc.nat(2), isDown: fc.boolean(), during: fc.option(fc.record({ key, value: fc.integer() }), { nil: undefined }), tick: fc.nat(5) })
)

test.prop([fc.array(fc.integer({ min: -20, max: 20 }), { minLength: 3, maxLength: 3 }), fc.option(fc.integer(), { nil: undefined }), fc.array(op, { maxLength: 30 })], { numRuns: 40 })("browsers writing offline, with clocks ahead or behind, and writing while they ask, each show a write at once, never have more to send than a key each, and all end with what the Worker keeps, on the page and in storage, with nothing left to send", async (skews, before, ops) => {
  const worker = openWorker()
  const browsers = []
  for (const [i, skew] of skews.entries())
    // The first may have kept something before things were kept for you at all, which it sends stamped at 0
    browsers.push(await openBrowser(worker, { skew, isKnown: true, saved: i === 0 && before !== undefined ? { "courses-saved": JSON.stringify(before) } : {} }))

  for (const op of ops) {
    worker.now += op.tick
    const browser = browsers[op.browser]
    if (op.kind === "write") {
      await browser.write(op.key, op.value)
      expect(browser.values[op.key].peek()).toBe(op.value)
      expect(browser.stored(op.key)).toBe(op.value)
      expect(browser.unsent()).toContain(op.key)
      expect(new Set(browser.unsent()).size).toBe(browser.unsent().length)
      continue
    }
    browser.enter()
    worker.isDown = op.isDown
    const { during } = op
    if (during && !op.isDown)
      worker.answered = async () => {
        await browser.values[during.key].edit(() => during.value)
        await vi.advanceTimersByTimeAsync(0)
      }
    const unsent = browser.unsent()
    await browser.sync()
    await vi.advanceTimersByTimeAsync(0)
    // Unreachable, everything stays to send; a write made while asking is neither lost nor taken as sent
    if (op.isDown)
      expect(browser.unsent()).toEqual(unsent)
    else if (during && worker.asked.at(-1)!.sent[during.key]?.value !== during.value && browser.stored(during.key) === during.value)
      expect(browser.unsent()).toContain(during.key)
    if (during && !op.isDown)
      expect(browser.stored(during.key)).toBe(during.value)
  }

  // Once each has asked, and asked again for what the others sent meanwhile
  worker.isDown = false
  for (let round = 0; round < 2; round++)
    for (const browser of browsers) {
      browser.enter()
      await browser.sync()
    }
  for (const browser of browsers) {
    expect(browser.unsent()).toEqual([])
    expect(browser.kept()?.entries ?? {}).toEqual(worker.kept)
    for (const name of SYNCED)
      expect(browser.values[name].peek()).toEqual(worker.kept[name]?.value ?? null)
  }
  // Each exchange was as one device, by its secret
  const devices = []
  for (const browser of browsers) {
    browser.enter()
    devices.push(await browser.deviceKept())
  }
  for (const { device, secret } of worker.asked)
    expect(devices.some(kept => kept?.id === device && `Bearer ${kept.id}.${kept.secret}` === secret)).toBe(true)
  vi.unstubAllGlobals()
})

const DIETS = ["vegan", "halal", "vegetarian"]

/**
 * Bursts of toggles of one key's set, each toggle in a burst made before the one before it is stored, as taps in a
 * row are, and the toggled sets that make: every toggle of the item, each of what the one before left
 */
const toggles = async (bursts: string[][]) => {
  const worker = openWorker()
  const browser = await openBrowser(worker, { isKnown: true })
  const diets = browser.synced("dining-diets", stored => new Set(Array.isArray(stored) ? stored as string[] : []), set => [...set])
  diets.peek()
  await vi.advanceTimersByTimeAsync(0)
  const expected = new Set<string>()
  for (const burst of bursts) {
    browser.enter()
    const done = burst.map(item => {
      if (!expected.delete(item))
        expected.add(item)
      return diets.edit(set => {
        const toggled = new Set(set)
        if (!toggled.delete(item))
          toggled.add(item)
        return toggled
      })
    })
    await Promise.all(done)
    await vi.advanceTimersByTimeAsync(0)
    flush()
    expect([...diets.peek()].sort()).toEqual([...expected].sort())
    expect([...browser.stored("dining-diets") as string[] ?? []].sort()).toEqual([...expected].sort())
  }
}

test("toggling vegan and then halal before the first is stored keeps both", () =>
  toggles([["vegan", "halal"]]))

test.prop([fc.array(fc.array(fc.constantFrom(...DIETS), { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 5 })], { numRuns: 30 })("toggles of a key made in a row, each before the one before it is stored, lose nothing: each is of what the one before left, on the page and as stored", toggles)

const tabOp = fc.oneof(
  fc.record({ kind: fc.constant("write" as const), tab: fc.nat(1), value: fc.integer() }),
  // Both tabs asking at once, as each does a moment after a write
  fc.record({ kind: fc.constant("sync" as const), first: fc.nat(1) })
)

test.prop([fc.integer({ min: 0, max: 3_600_000 }), fc.array(tabOp, { minLength: 1, maxLength: 14 })], { numRuns: 30 })("two tabs of a browser whose clock runs ahead, each writing one key and both asking at once within one instant of the Worker's clock, with no lock between them and each answer heard only once the other's has been, end with the last write on the Worker and in both tabs", async (ahead, ops) => {
  const worker = openWorker()
  const storage = new Map<string, string>()
  const browser = browserStorage()
  const tabs = [await openBrowser(worker, { skew: ahead, isKnown: true, storage, browser }), await openBrowser(worker, { skew: ahead, isKnown: true, storage, browser })]
  let last: number | undefined
  for (const op of ops) {
    if (op.kind === "write") {
      await tabs[op.tab].write("dining-diets", last = op.value)
      continue
    }
    // The first to reach the Worker hears last
    worker.answered = () => vi.advanceTimersByTimeAsync(0)
    await Promise.all([tabs[op.first].sync(), tabs[1 - op.first].sync()])
    await vi.advanceTimersByTimeAsync(0)
  }
  await tabs[0].sync()
  await vi.advanceTimersByTimeAsync(0)
  flush()
  expect(worker.kept["dining-diets"]?.value).toBe(last)
  expect(tabs[0].unsent()).toEqual([])
  for (const tab of tabs)
    expect(tab.values["dining-diets"].peek()).toBe(last ?? null)
  vi.unstubAllGlobals()
})

test.prop([fc.array(fc.record({ key, value: fc.integer(), isFailing: fc.boolean() }), { minLength: 1, maxLength: 12 })], { numRuns: 30 })("with storage that fails, as in private browsing or when full, every write still shows on the page, is stored by the first write storage takes again, and reaches the Worker once storage works, as the device it's sent as is only what's stored", async writes => {
  const worker = openWorker()
  const browser = await openBrowser(worker, { isKnown: true })
  const expected: Partial<Record<Key, unknown>> = {}
  for (const { key, value, isFailing } of writes) {
    browser.browser.setFailing(isFailing)
    await browser.write(key, expected[key] = value)
    expect(browser.values[key].peek()).toBe(value)
    if (!isFailing)
      for (const [name, kept] of Object.entries(expected))
        expect(browser.stored(name as Key)).toBe(kept)
  }
  browser.browser.setFailing(true)
  await browser.sync()
  expect(worker.asked).toEqual([])
  browser.browser.setFailing(false)
  await browser.sync()
  for (const [name, kept] of Object.entries(expected)) {
    expect(worker.kept[name]?.value).toBe(kept)
    expect(browser.values[name as Key].peek()).toBe(kept)
  }
  vi.unstubAllGlobals()
})

test("a visit that saves nothing asks the Worker for nothing and makes no device, and one that does is asked as a device made then", async () => {
  const worker = openWorker()
  const browser = await openBrowser(worker)
  await browser.sync()
  expect(worker.asked).toEqual([])
  expect(await browser.deviceKept()).toBeUndefined()
  expect(browser.kept()).toMatchObject({ entries: {}, unsent: [] })
  await browser.write("parking-permit", "commuter")
  await browser.sync()
  const device = await browser.deviceKept()
  const { by } = browser.kept()!
  expect(worker.asked).toEqual([{ device: device!.id, secret: `Bearer ${device!.id}.${device!.secret}`, sent: { "parking-permit": { value: "commuter", at: NOON, by } } }])
  expect(worker.kept["parking-permit"]).toEqual({ value: "commuter", at: NOON, by, wrote: NOON })
})

test("a browser whose storage lost its device takes it back from the Worker's cookie, and with it what's kept for you", async () => {
  const worker = openWorker()
  worker.cookie = { device: "d".repeat(22), secret: "s".repeat(43) }
  worker.kept = { "dining-hall": { value: "hoco", at: NOON - 5, by: "other" } }
  const browser = await openBrowser(worker)
  await browser.sync()
  expect(worker.asked).toEqual([{ device: worker.cookie.device, secret: `Bearer ${worker.cookie.device}.${worker.cookie.secret}`, sent: {} }])
  expect(await browser.deviceKept()).toEqual({ id: worker.cookie.device, secret: worker.cookie.secret })
  expect(browser.values["dining-hall"].peek()).toBe("hoco")
  expect(browser.stored("dining-hall")).toBe("hoco")
  // Taking it wasn't a write of this browser's, so there's nothing to send back
  expect(browser.unsent()).toEqual([])
})

test("once started, a page asks as it loads, a moment after the last of a few writes, and on coming back online and back to the page", async () => {
  const worker = openWorker()
  worker.cookie = { device: "d".repeat(22), secret: "s".repeat(43) }
  const browser = await openBrowser(worker)
  browser.startSync()
  await vi.advanceTimersByTimeAsync(0)
  expect(worker.asked).toHaveLength(1)

  // A few writes in a row go together, a second after the last
  await browser.write("dining-hall", "hoco")
  await vi.advanceTimersByTimeAsync(600)
  await browser.write("dining-diets", ["vegan"])
  await vi.advanceTimersByTimeAsync(990)
  expect(worker.asked).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(10)
  expect(worker.asked).toHaveLength(2)
  expect(Object.keys(worker.asked[1].sent).sort()).toEqual(["dining-diets", "dining-hall"])
  // The same value again is no write
  await browser.write("dining-hall", "hoco")
  await vi.advanceTimersByTimeAsync(2000)
  expect(worker.asked).toHaveLength(2)

  browser.window.dispatchEvent(new Event("online"))
  await vi.advanceTimersByTimeAsync(0)
  expect(worker.asked).toHaveLength(3)
  browser.page.visibilityState = "hidden"
  browser.page.dispatchEvent(new Event("visibilitychange"))
  await vi.advanceTimersByTimeAsync(0)
  expect(worker.asked).toHaveLength(3)
  browser.page.visibilityState = "visible"
  browser.page.dispatchEvent(new Event("visibilitychange"))
  await vi.advanceTimersByTimeAsync(0)
  expect(worker.asked).toHaveLength(4)
  expect(browser.unsent()).toEqual([])
})

test("however many writes are made offline, what's to send is the latest of each key and no more, sent in one exchange", async () => {
  const worker = openWorker()
  const browser = await openBrowser(worker, { isKnown: true })
  worker.isDown = true
  for (let i = 0; i < 200; i++)
    await browser.write(SYNCED[i % 3], i)
  expect(browser.unsent()).toEqual([...SYNCED.slice(0, 3)].sort())
  const size = JSON.stringify(browser.kept()).length
  await browser.write(SYNCED[0], 200)
  expect(JSON.stringify(browser.kept()).length).toBe(size)
  worker.isDown = false
  await browser.sync()
  expect(worker.asked.map(({ sent }) => Object.fromEntries(Object.entries(sent).map(([key, { value }]) => [key, value])))).toEqual([{ [SYNCED[0]]: 200, [SYNCED[1]]: 199, [SYNCED[2]]: 197 }])
  expect(browser.unsent()).toEqual([])
})

test("two tabs of one browser are one browser: each shows the other's writes as its channel tells it, and stamps as the one browser", async () => {
  const worker = openWorker()
  const storage = new Map<string, string>()
  const browser = browserStorage()
  const a = await openBrowser(worker, { storage, browser })
  const b = await openBrowser(worker, { storage, browser })
  const tell = async (to: typeof a) => {
    to.enter()
    await vi.advanceTimersByTimeAsync(0)
    flush()
  }
  await a.write("laundry-favorites", ["adams"])
  const first = a.kept()!.entries["laundry-favorites"]
  await tell(b)
  expect(b.values["laundry-favorites"].peek()).toEqual(["adams"])
  await b.write("laundry-favorites", ["adams", "christensen"])
  await tell(a)
  expect(a.values["laundry-favorites"].peek()).toEqual(["adams", "christensen"])
  const { by, entries, unsent } = a.kept()!
  expect(entries["laundry-favorites"]).toMatchObject({ by, value: ["adams", "christensen"] })
  expect(first.by).toBe(by)
  expect(entries["laundry-favorites"].at).toBeGreaterThan(first.at)
  expect(unsent).toEqual(["laundry-favorites"])
})

//#region What a browser kept before its things were one document

const before = fc.record({
  values:  fc.dictionary(fc.constantFrom(...SYNCED), fc.oneof(fc.integer(), fc.array(fc.string({ maxLength: 3 }), { maxLength: 2 }))),
  /** Whether it had synced, and if so its stamps and what was still to send */
  syncing: fc.option(fc.record({ by: fc.constant("me"), stamps: fc.dictionary(fc.constantFrom(...SYNCED), fc.record({ at: fc.nat(99), by: fc.constantFrom("me", "other") })), pending: fc.subarray([...SYNCED]) }), { nil: undefined })
})

test.prop([before])("what a browser kept before is its document: each value as it was under the stamp it had, those still to send still to send, a browser that never synced sending every one stamped at 0, and its writes from now on made under an id of their own", async ({ values, syncing }) => {
  const { fromBefore } = await import("../../src/shell/sync.mts")
  const storage = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]))
  if (syncing)
    storage.set("sync", JSON.stringify(syncing))
  const doc = fromBefore({ getItem: key => storage.get(key) ?? null }, "this-page")
  const kept = Object.keys(values) as Key[]
  const stamped = syncing ? kept.filter(key => syncing.stamps[key]) : kept
  expect(Object.keys(doc.entries).sort()).toEqual([...stamped].sort())
  for (const name of stamped)
    expect(doc.entries[name]).toEqual({ value: values[name], ...syncing ? syncing.stamps[name] : { at: 0, by: "this-page" } })
  expect([...doc.unsent].sort()).toEqual(stamped.filter(key => !syncing || syncing.pending.includes(key)).sort())
  expect(doc.by).toBe("this-page")
})

test("storage that can't be read, or that holds something that isn't what a page kept, is an empty document rather than a failure", async () => {
  const { fromBefore } = await import("../../src/shell/sync.mts")
  expect(fromBefore({ getItem: () => { throw new DOMException("Storage is off", "SecurityError") } }, "x")).toEqual({ by: "x", entries: {}, unsent: [] })
  expect(fromBefore({ getItem: key => key === "sync" ? "{not json" : "also not" }, "x")).toEqual({ by: "x", entries: {}, unsent: [] })
  expect(fromBefore({ getItem: key => key === "sync" ? JSON.stringify({ by: 5, stamps: "no", pending: 7 }) : null }, "x")).toEqual({ by: "x", entries: {}, unsent: [] })
})

test("a browser's first visit since makes the document from what it kept, once, and syncs it as it would any write", async () => {
  const worker = openWorker()
  const saved = { "courses-saved": JSON.stringify(["202610:12496"]), "dining-hall": JSON.stringify("hoco"), sync: JSON.stringify({ by: "me", stamps: { "courses-saved": { at: 7, by: "me" }, "dining-hall": { at: 3, by: "me" } }, pending: ["courses-saved"] }) }
  const browser = await openBrowser(worker, { saved, isKnown: true })
  expect(browser.values["courses-saved"].peek()).toEqual(["202610:12496"])
  expect(browser.values["dining-hall"].peek()).toBe("hoco")
  const made = browser.kept()
  expect(made?.unsent).toEqual(["courses-saved"])
  // Opened again, it's read as kept, not made again
  await openBrowser(worker, { storage: browser.storage, browser: browser.browser })
  expect(browser.kept()).toEqual(made)
  browser.enter()
  await browser.sync()
  expect(worker.asked.map(({ sent }) => sent)).toEqual([{ "courses-saved": { value: ["202610:12496"], at: 7, by: "me" } }])
  expect(worker.kept["courses-saved"]?.value).toEqual(["202610:12496"])
})

//#endregion

test("a browser whose clock runs an hour ahead, whose answer never came, sends its write again after another browser's later one, which stands", async () => {
  const worker = openWorker()
  const phone = await openBrowser(worker, { skew: 3_600_000, isKnown: true })
  const laptop = await openBrowser(worker, { isKnown: true })
  await phone.write("dining-hall", "philbrook")
  phone.enter()
  worker.answered = () => {
    worker.answered = undefined
    throw new TypeError("Failed to fetch")
  }
  await phone.sync()
  worker.now += 1_000
  await laptop.write("dining-hall", "hoco")
  laptop.enter()
  await laptop.sync()
  worker.now += 1_000
  phone.enter()
  expect(phone.unsent()).toEqual(["dining-hall"])
  await phone.sync()
  expect(worker.kept["dining-hall"]?.value).toBe("hoco")
  expect(phone.values["dining-hall"].peek()).toBe("hoco")
  vi.unstubAllGlobals()
})

test("a key a page of before cleared, stamped and still to send, is made a write of null to send, so the Worker's old value doesn't come back; one never synced and empty is nothing", async () => {
  const { fromBefore } = await import("../../src/shell/sync.mts")
  const storage = new Map([["parking-permit", "null"], ["sync", JSON.stringify({ by: "old", stamps: { "parking-permit": { at: 2_000, by: "old" } }, pending: ["parking-permit"] })]])
  expect(fromBefore({ getItem: key => storage.get(key) ?? null }, "new")).toEqual({
    by:      "new",
    entries: { "parking-permit": { value: null, at: 2_000, by: "old" } },
    unsent:  ["parking-permit"]
  })
  expect(fromBefore({ getItem: key => key === "parking-permit" ? "null" : null }, "new")).toEqual({ by: "new", entries: {}, unsent: [] })
})

test("a page of before still open in this browser, which can't send since this version took its device, has each write it makes taken in by this one and sent, newer than what's shown or not at all", async () => {
  const worker = openWorker()
  const storage = new Map<string, string>()
  const browser = await openBrowser(worker, { isKnown: true, storage })
  browser.startSync()
  await vi.advanceTimersByTimeAsync(0)
  // The page of before writes as main did before this version: the key, and its stamp and pending in `sync`
  const older = (key: Key, value: unknown, at: number) => {
    storage.set(key, JSON.stringify(value))
    const sync = JSON.parse(storage.get("sync") ?? JSON.stringify({ by: "old-page", stamps: {}, pending: [] }))
    storage.set("sync", JSON.stringify({ ...sync, stamps: { ...sync.stamps, [key]: { at, by: "old-page" } }, pending: [...new Set([...sync.pending, key])] }))
    browser.window.dispatchEvent(Object.assign(new Event("storage"), { key: "sync" }))
  }
  older("dining-hall", "hoco", worker.now)
  await vi.advanceTimersByTimeAsync(2_000)
  flush()
  expect(browser.values["dining-hall"].peek()).toBe("hoco")
  expect(worker.kept["dining-hall"]?.value).toBe("hoco")
  // A write here after it is newer, and an old one heard again changes nothing
  worker.now += 10
  await browser.write("dining-hall", "philbrook")
  older("dining-diets", ["vegan"], worker.now - 5_000)
  browser.window.dispatchEvent(Object.assign(new Event("storage"), { key: "sync" }))
  await vi.advanceTimersByTimeAsync(2_000)
  flush()
  expect(browser.values["dining-hall"].peek()).toBe("philbrook")
  expect(worker.kept["dining-hall"]?.value).toBe("philbrook")
  expect(worker.kept["dining-diets"]?.value).toEqual(["vegan"])
  vi.unstubAllGlobals()
})

//#region Code of different releases, each with its own format of a key

const KEY = "courses-saved"

type Saved = string[] | { version: number, keys: string[], marks: number[] }

const readList = (stored: unknown): string[] =>
  Array.isArray(stored) ? stored.filter(item => typeof item === "string") : []

/** The key's format as a release has it: a bare list at first, then versions that each upgrade the one before */
const formatOf = (code: number): Format<Saved> => code === 0 ? format<Saved>(readList) : {
  version:  code,
  schema:   v.object({ version: v.literal(code), keys: v.array(v.string()), marks: v.array(v.number()) }),
  upgrades: [
    older => ({ version: 1, keys: readList(older), marks: [] }),
    ...Array.from({ length: code - 1 }, (_, i) => (older: unknown) => ({ ...Object(older), version: i + 2, marks: [...Object(older).marks, i + 2] }))
  ]
}

/** What a release writes for some keys */
const savedBy = (code: number, keys: string[]): Saved =>
  code ? { version: code, keys, marks: Array.from({ length: code - 1 }, (_, i) => i + 2) } : keys

const keysOf = (saved: Saved) =>
  Array.isArray(saved) ? saved : saved.keys

const visitOp = fc.record({
  device: fc.nat(2),
  /** What it saves, if anything, before or after it asks, if it asks: sections, each once, as a list holds them */
  writes: fc.option(fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { maxLength: 3 }), { nil: undefined }),
  asks:   fc.constantFrom("no", "after", "before"),
  tick:   fc.integer({ min: 1, max: 5 })
})

test.prop([fc.array(fc.nat(2), { minLength: 3, maxLength: 3 }), fc.array(visitOp, { maxLength: 12 })], { numRuns: 30 })("linked browsers on different releases settle on what the Worker keeps, older code never writing over what newer code wrote, and holding it whole", async (codes, ops) => {
  const worker = openWorker()
  const devices = codes.map(code => ({ code, storage: new Map<string, string>(), browser: browserStorage() }))

  /** A browser's page opened, as a visit is, to write, to ask the Worker, or both */
  const visit = async (device: typeof devices[number], writes: string[] | undefined, asks: string) => {
    const known = formatOf(device.code)
    const page = await openBrowser(worker, { isKnown: true, storage: device.storage, browser: device.browser, formats: { [KEY]: known } })
    const before = page.stored(KEY)
    // Reading is no write: what's there stays as it was, and reads as its upgrade, or as nothing if it's newer
    expect(page.stored(KEY)).toEqual(before)
    expect(page.values[KEY].peek()).toEqual(readKept(known, before))

    const write = async () => {
      if (!writes)
        return
      const held = page.stored(KEY)
      const wasUnsent = page.unsent().includes(KEY)
      await page.write(KEY, savedBy(device.code, writes))
      // What newer code wrote is left exactly as it is, and the write isn't sent
      if (versionOf(held) > device.code) {
        expect(page.stored(KEY)).toEqual(held)
        expect(page.unsent().includes(KEY)).toBe(wasUnsent)
      }
      else
        expect(readKept(known, page.stored(KEY))).toEqual(savedBy(device.code, writes))
    }

    if (asks === "after")
      await write()
    if (asks !== "no") {
      page.enter()
      await page.sync()
    }
    if (asks !== "after")
      await write()
    // What a browser holds never goes back a version
    expect(versionOf(page.stored(KEY))).toBeGreaterThanOrEqual(versionOf(before))
  }

  for (const { device, writes, asks, tick } of ops) {
    worker.now += tick * 1000
    await visit(devices[device], writes, asks)
  }
  // Everyone asks twice more, writing nothing: once to send, once to hear the rest
  for (let round = 0; round < 2; round++)
    for (const device of devices) {
      worker.now += 1000
      await visit(device, undefined, "before")
    }

  const newest = formatOf(2)
  for (const device of devices) {
    const page = await openBrowser(worker, { storage: device.storage, browser: device.browser })
    const held = page.stored(KEY)
    expect(page.unsent()).toEqual([])
    // Each holds what the Worker keeps, whole, whether or not its code reads it
    expect(held).toEqual(worker.kept[KEY]?.value ?? null)
    const found = read(formatOf(device.code), held)
    if (versionOf(held) > device.code)
      expect(found).toEqual({ newer: versionOf(held) })
    else
      expect("value" in found && keysOf(found.value)).toEqual(keysOf(readKept(newest, held)))
  }
  vi.unstubAllGlobals()
})

test("a tab on older code neither reads nor writes over what a tab on newer code kept since it loaded, and newer code reads what older code kept as its upgrade", async () => {
  const worker = openWorker()
  const storage = new Map([[KEY, JSON.stringify(["a"])]])
  const browser = browserStorage()
  const old = await openBrowser(worker, { isKnown: true, storage, browser, formats: { [KEY]: formatOf(0) } })
  expect(old.values[KEY].peek()).toEqual(["a"])
  expect(old.kept()?.entries[KEY]?.at).toBe(0)
  // Another tab, on the next release, saves one more
  const next = await openBrowser(worker, { storage, browser, formats: { [KEY]: formatOf(1) } })
  const newer = savedBy(1, ["a", "b"])
  await next.write(KEY, newer)
  old.enter()
  await vi.advanceTimersByTimeAsync(0)
  flush()
  await old.write(KEY, ["a", "c"])
  // Its write isn't kept, so what's sent of the key is what the newer tab kept, as it kept it, and what the tab
  // shows stays its own
  expect(old.stored(KEY)).toEqual(newer)
  expect(old.values[KEY].peek()).toEqual(["a", "c"])
  // What's taken from another device on newer code is held as it came, and what the tab shows stays its own
  const taken = savedBy(2, ["z"])
  worker.kept = { [KEY]: { at: 5, by: "other", value: taken } }
  await old.sync()
  await vi.advanceTimersByTimeAsync(0)
  flush()
  expect(old.stored(KEY)).toEqual(taken)
  expect(old.values[KEY].peek()).toEqual(["a", "c"])
  expect(worker.asked.at(-1)!.sent[KEY]?.value).toEqual(newer)

  // The next release's code reads what it kept, and a release after that upgrades it, kept as it was until it's changed
  const kept = new Map([[KEY, JSON.stringify(newer)]])
  const one = await openBrowser(openWorker(), { storage: kept, formats: { [KEY]: formatOf(1) } })
  expect(one.values[KEY].peek()).toEqual(newer)
  const latest = await openBrowser(openWorker(), { storage: kept, browser: one.browser, formats: { [KEY]: formatOf(2) } })
  expect(latest.values[KEY].peek()).toEqual(savedBy(2, ["a", "b"]))
  expect(latest.stored(KEY)).toEqual(newer)
  await latest.write(KEY, savedBy(2, ["b"]))
  expect(latest.stored(KEY)).toEqual(savedBy(2, ["b"]))
  expect(latest.unsent()).toEqual([KEY])
  vi.unstubAllGlobals()
})

//#endregion

//#region Known bugs

/**
 * A browser's storage that may lose your things without a word, as a throwaway WebKit store does between loads, and
 * real Safari's automation store: once `lose` is called, what was put is gone, a put still resolves, and nothing
 * read is ever there. Only your things are lost (/prefs.json), so the device they're sent as is as it was
 */
const lossyStorage = () => {
  const inner = browserStorage()
  let isLosing = false
  const caches = {
    ...inner.caches,
    open: async (name: string) => {
      const cache = await inner.caches.open(name)
      return {
        match: async (key: string) => isLosing && key === PREFS ? undefined : cache.match(key),
        put:   async (key: string, response: Response) => isLosing && key === PREFS ? void await response.text() : cache.put(key, response)
      }
    }
  }
  return { ...inner, caches, lose: () => void (isLosing = true) }
}

test("[BRUH-01] with storage that loses what's put without a word, every write still shows for as long as the page lasts, none undoing another, and all reach the Worker", () => fc.assert(fc.asyncProperty(fc.array(fc.record({ key, value: fc.integer() }), { minLength: 2, maxLength: 8 }), fc.nat(7), async (writes, lostAfter) => {
  const worker = openWorker()
  const storage = lossyStorage()
  const browser = await openBrowser(worker, { isKnown: true, browser: storage })
  const expected: Partial<Record<Key, unknown>> = {}
  for (const [i, { key, value }] of writes.entries()) {
    const isLost = i >= lostAfter % writes.length
    if (isLost)
      storage.lose()
    await browser.write(key, expected[key] = value)
    // What already holds: until storage loses anything, a write shows at once and is stored
    if (!isLost)
      expect([browser.values[key].peek(), browser.stored(key)]).toEqual([value, value])
  }
  for (const [name, written] of Object.entries(expected))
    expect(browser.values[name as Key].peek(), `${name} after every write`).toBe(written)
  await browser.sync()
  for (const [name, written] of Object.entries(expected))
    expect(worker.kept[name]?.value, `${name} as the Worker keeps it`).toBe(written)
  vi.unstubAllGlobals()
}), { numRuns: 30 }))

//#endregion
