// Your things (src/shell/sync.mts, over bruh/kept) in a browser whose Cache Storage loses what was written without a
// word, as Safari's does for a store that isn't persistent with no service worker active: a write resolves, and the
// next read finds nothing. The page is the modules loaded afresh over such a store, and the Worker answers `state`
// by merging what it's sent, as tests/shell/sync.test.mts' does. Storage that throws is that file's; this is storage
// that forgets

import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { flush } from "bruh/reactive"
import type { Entries } from "bruh/merge"
import { type Key, SYNCED, absorbedByVersion } from "../../src/shared/sync.mts"
import { CACHE } from "../../src/reminders/browser/store.mts"
import { browserStorage } from "../reminders/browser.mts"

const NOON = Date.UTC(2026, 9, 7, 16)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A browser whose page keeps your things, with a store that can lose them, and the Worker it sends them to */
const openBrowser = async () => {
  const browser = browserStorage()
  /** Whether the store has forgotten what it held, and goes on taking writes it doesn't keep */
  let isLost = false
  const caches = {
    has:  browser.caches.has,
    open: async (name: string) => {
      const cache = await browser.caches.open(name)
      return name !== CACHE ? cache : {
        match: async (key: string) => isLost ? undefined : cache.match(key),
        put:   async (key: string, response: Response) => isLost ? void await response.text() : cache.put(key, response)
      }
    }
  }
  /** Everything the Worker was sent, merged as it keeps it */
  let kept: Entries = {}
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  vi.setSystemTime(NOON)
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState })
  const window = new EventTarget()
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  vi.stubGlobal("caches", caches)
  vi.stubGlobal("BroadcastChannel", browser.BroadcastChannel)
  vi.stubGlobal("navigator", { locks: browser.locks, onLine: true })
  vi.stubGlobal("document", page)
  vi.stubGlobal("addEventListener", window.addEventListener.bind(window))
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    if (new URL(input, "https://notunh.app").pathname === "/api/session")
      return new Response(null, { status: 204 })
    const [sent, at] = JSON.parse(init.body as string) as [Entries, number]
    kept = absorbedByVersion(kept, sent, Date.now(), at)
    return Response.json(kept)
  })
  vi.resetModules()
  const sync = await import("../../src/shell/sync.mts")
  const values = Object.fromEntries(SYNCED.map(key => [key, sync.synced(key, stored => stored)])) as Record<Key, ReturnType<typeof sync.synced<unknown>>>
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms)
    flush()
  }
  for (const value of Object.values(values))
    value.peek()
  await settle()
  return {
    /** Writes a key, as a tap does, and lets what follows run short of sending it */
    write: async (key: Key, value: unknown) => {
      await values[key].edit(() => value)
      await settle()
    },
    /** What the page shows of every key that's been written */
    shown:  () => Object.fromEntries(SYNCED.flatMap(key => values[key].peek() === null ? [] : [[key, values[key].peek()]])),
    /** What the Worker keeps of every key, once the page has had long enough to send */
    sent:   async () => {
      await settle(60_000)
      return Object.fromEntries(Object.entries(kept).map(([key, entry]) => [key, entry.value]))
    },
    /** Whether the page says this browser is losing your things */
    isForgetting: () => sync.isForgetting.peek(),
    /** The store forgets what it held and stops keeping, as between two loads in such a browser */
    lose:   () => void (isLost = true),
    settle
  }
}

/** Taps: each a key of yours and what it's set to, a list holding each item once, of at least two keys */
const taps = fc.uniqueArray(fc.tuple(fc.constantFrom(...SYNCED), fc.oneof(fc.boolean(), fc.string({ minLength: 1 }), fc.uniqueArray(fc.string(), { minLength: 1 }))), { minLength: 2, maxLength: 5, selector: ([key]) => key })

test("where storage keeps what's written, every tap shows and is sent", () =>
  fc.assert(fc.asyncProperty(taps, async written => {
    const browser = await openBrowser()
    for (const [key, value] of written)
      await browser.write(key, value)
    expect(browser.shown()).toEqual(Object.fromEntries(written))
    expect(await browser.sent()).toEqual(Object.fromEntries(written))
    expect(browser.isForgetting()).toBe(false)
  }), { numRuns: 20 })
)

test("[BRUH-01] where storage loses what was written, without a word, a later tap keeps the earlier ones on, and all of them are sent", () =>
  fc.assert(fc.asyncProperty(taps, fc.context(), async (written, context) => {
    const browser = await openBrowser()
    const [[firstKey, first], ...rest] = written
    // What already holds: a tap shows at once, and is stored
    await browser.write(firstKey, first)
    expect(browser.shown()).toEqual({ [firstKey]: first })
    expect(browser.isForgetting()).toBe(false)
    browser.lose()
    for (const [key, value] of rest)
      await browser.write(key, value)
    context.log(JSON.stringify(browser.shown()))
    expect(browser.shown()).toEqual(Object.fromEntries(written))
    expect(await browser.sent()).toEqual(Object.fromEntries(written))
    expect(browser.shown()).toEqual(Object.fromEntries(written))
    // The loss is said
    expect(browser.isForgetting()).toBe(true)
  }), { numRuns: 20 })
)
