// The page's policy for what it observes over time (src/shell/observed.mts), as bruh/time runs it: a live source
// polled while the page is in view, one request at a time, given up on after 15 s, and asked less often while it
// fails; and an immutable file, loaded however many tries it takes

import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { HOUR } from "../../src/shared/time.mts"
import { arrayOf } from "../../src/shared/json.mts"
import { fakePage, leavePage } from "./page.mts"

const INTERVAL = 5_000

afterEach(leavePage)

/** A fresh page at noon in Durham, so nothing here comes back on a new day or reloads for it */
const load = async () => {
  const page = fakePage({ at: Date.UTC(2026, 9, 7, 16) })
  vi.spyOn(console, "error").mockImplementation(() => {})
  const { r } = await import("bruh/reactive")
  const { poll: observe } = await import("bruh/time")
  const { LIVE, backingOff, reported } = await import("../../src/shell/observed.mts")
  const { isVisible } = await import("../../src/shell/lifecycle.mts")
  /** A live source polled as the page's are, started at once, and backing off as it fails where it's to */
  const poll = <T,>(f: (signal: AbortSignal) => Promise<T>, every: number, { backs = false } = {}) => {
    const ask = reported<unknown, T>((_, signal) => f(signal))
    const observed = observe(r(), backs ? backingOff(ask) : ask, { active: isVisible, every, ...LIVE })
    observed.last.peek()
    return observed
  }
  return { ...page, poll }
}

/** Every request poll makes, answering after its delay or never, and given up on when cancelled, as fetch is */
const requests = (delays: (number | undefined)[]) => {
  const made: { signal: AbortSignal, isSettled: boolean, wasVisible: boolean }[] = []
  const f = (signal: AbortSignal) => {
    const request = { signal, isSettled: false, wasVisible: document.visibilityState === "visible" }
    made.push(request)
    const delay = delays[(made.length - 1) % delays.length]
    return new Promise<void>((resolve, reject) => {
      const settle = (f: () => void) => {
        if (request.isSettled)
          return
        request.isSettled = true
        f()
      }
      signal.addEventListener("abort", () => settle(() => reject(signal.reason)))
      if (delay !== undefined)
        setTimeout(() => settle(resolve), delay)
    })
  }
  const inFlight = () => made.filter(request => !request.isSettled)
  return { made, f, inFlight }
}

const steps = fc.array(
  fc.oneof(
    fc.constant({ kind: "visible" as const }),
    fc.constant({ kind: "hidden" as const }),
    fc.record({ kind: fc.constant("wait" as const), ms: fc.integer({ min: 0, max: 4 * INTERVAL }) })
  ),
  { maxLength: 30 }
)
const delays = fc.array(fc.option(fc.integer({ min: 0, max: 3 * INTERVAL }), { nil: undefined }), { minLength: 1, maxLength: 5 })

test("poll keeps one request in flight at most, only while visible, cancelling on hide and asking again on coming back", async () => {
  await fc.assert(fc.asyncProperty(steps, delays, async (steps, delays) => {
    const { poll, setVisibility } = await load()
    const { made, f, inFlight } = requests(delays)
    const { stop } = poll(f, INTERVAL)
    try {
      expect(made).toHaveLength(1)
      let isHidden = false
      for (const step of steps) {
        const wasHidden = isHidden
        const count = made.length
        if (step.kind === "wait")
          await vi.advanceTimersByTimeAsync(step.ms)
        else {
          setVisibility(step.kind)
          isHidden = step.kind === "hidden"
          await vi.advanceTimersByTimeAsync(0)
        }
        expect(inFlight().length).toBeLessThanOrEqual(1)
        expect(made.every(request => request.wasVisible)).toBe(true)
        if (step.kind === "hidden")
          expect(inFlight()).toHaveLength(0)
        if (step.kind === "visible" && wasHidden)
          expect(made).toHaveLength(count + 1)
      }
    }
    finally {
      stop()
      vi.clearAllTimers()
    }
  }))
})

test("a request left hanging while the page was hidden doesn't hold up the next one on coming back", async () => {
  await fc.assert(fc.asyncProperty(
    // Hidden before the request would time out, and away for less than the hour that makes the page reload
    fc.integer({ min: 0, max: 14_999 }),
    fc.integer({ min: 0, max: HOUR - 1 }),
    async (before, away) => {
      const { poll, setVisibility } = await load()
      // The first request never answers, as one suspended with the page may not, and the rest answer at once
      const { made, f } = requests([undefined, 0])
      let answered = 0
      const { stop } = poll(signal => f(signal).then(() => answered++), INTERVAL)
      try {
        await vi.advanceTimersByTimeAsync(before)
        setVisibility("hidden")
        await vi.advanceTimersByTimeAsync(away)
        const count = made.length
        setVisibility("visible")
        await vi.advanceTimersByTimeAsync(INTERVAL)
        expect(made.length).toBeGreaterThan(count)
        expect(answered).toBeGreaterThan(0)
      }
      finally {
        stop()
        vi.clearAllTimers()
      }
    }
  ), { numRuns: 25 })
})

test("stopping cancels the request in flight, and nothing is asked after", async () => {
  const { poll, setVisibility } = await load()
  const { made, f } = requests([undefined])
  const live = poll(f, INTERVAL)
  live.stop()
  expect(made[0].signal.aborted).toBe(true)
  setVisibility("hidden")
  setVisibility("visible")
  await vi.advanceTimersByTimeAsync(10 * INTERVAL)
  expect(made).toHaveLength(1)
  expect(live.last.peek()).toBeUndefined()
  expect(live.error.peek()).toBeUndefined()
})

test("an answer is kept with when it was received, a failure keeps it as the last answer apart from the failure, and a cancelled request says nothing", async () => {
  const { poll, setVisibility } = await load()
  const cancelled = poll(async signal => {
    await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  }, INTERVAL)
  setVisibility("hidden")
  await vi.advanceTimersByTimeAsync(0)
  expect(cancelled.last.peek()).toBeUndefined()
  expect(cancelled.error.peek()).toBeUndefined()
  expect(console.error).not.toHaveBeenCalled()
  cancelled.stop()

  setVisibility("visible")
  let answer = async () => "first"
  const failing = poll(() => answer(), INTERVAL)
  await vi.advanceTimersByTimeAsync(0)
  expect(failing.last.peek()).toEqual({ value: "first", received: Date.now() })
  expect(failing.error.peek()).toBeUndefined()
  const received = Date.now()
  answer = async () => { throw new Error("Load failed") }
  await vi.advanceTimersByTimeAsync(INTERVAL)
  expect(failing.last.peek()).toEqual({ value: "first", received })
  expect(failing.error.peek()).toEqual(new Error("Load failed"))
  expect(console.error).toHaveBeenCalledWith(new Error("Load failed"))
  answer = async () => "second"
  await vi.advanceTimersByTimeAsync(INTERVAL)
  expect(failing.last.peek()).toEqual({ value: "second", received: Date.now() })
  expect(failing.error.peek()).toBeUndefined()
  expect(console.error).toHaveBeenCalledTimes(1)
  failing.stop()
})

test("a request taking 15 s is given up on and reported as failing, and the next goes ahead", async () => {
  const { poll } = await load()
  const { made, f } = requests([undefined, 0])
  const live = poll(f, INTERVAL)
  await vi.advanceTimersByTimeAsync(14_999)
  expect(made).toHaveLength(1)
  expect(live.error.peek()).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(live.error.peek()).toEqual(expect.objectContaining({ name: "TimeoutError" }))
  expect(live.last.peek()).toBeUndefined()
  expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }))
  expect(made).toHaveLength(2)
  live.stop()
})

/** A refusal as a fetch of JSON fails with one (src/shared/json.mts), with its headers */
const refusal = (headers: Record<string, string> = {}) =>
  new Error("429 from Umo", { cause: new Response("", { status: 429, headers }) })

test("a live source refusing for ten minutes is asked 5, 15, then 60 s apart, at most 20 times, and once it answers, every 5 s again", async () => {
  const { poll } = await load()
  const asks: number[] = []
  let answers = false
  const live = poll(async () => {
    asks.push(Date.now())
    if (!answers)
      throw refusal()
    return []
  }, INTERVAL, { backs: true })
  for (let step = 0; step < 120; step++)
    await vi.advanceTimersByTimeAsync(INTERVAL)
  expect(asks.length).toBeLessThanOrEqual(20)
  const gaps = asks.slice(1).map((at, i) => at - asks[i])
  expect(gaps.slice(0, 3)).toEqual([5_000, 15_000, 60_000])
  expect(new Set(gaps.slice(2))).toEqual(new Set([60_000]))
  // Answering again, it's asked as soon as its wait is up, and every 5 s from then
  answers = true
  const before = asks.length
  for (let step = 0; step < 12; step++)
    await vi.advanceTimersByTimeAsync(INTERVAL)
  const since = asks.slice(before)
  expect(since[0] - asks[before - 1]).toBeLessThanOrEqual(60_000)
  expect(since.slice(1).map((at, i) => at - since[i])).toEqual(since.slice(1).map(() => INTERVAL))
  expect(live.error.peek()).toBeUndefined()
  live.stop()
})

test("a live source that says when to ask again isn't asked before then, by Retry-After in seconds or as a date, or by x-ratelimit-reset", async () => {
  for (const [headers, wait] of [
    [{ "retry-after": "60" }, 60_000],
    [{ "retry-after": new Date(Date.UTC(2026, 9, 7, 16, 2)).toUTCString() }, 120_000],
    [{ "x-ratelimit-reset": String(Date.UTC(2026, 9, 7, 16, 0, 30) / 1000) }, 30_000],
    [{ "retry-after": "86400" }, 5 * 60_000]
  ] as const) {
    const { poll } = await load()
    const asks: number[] = []
    const live = poll(async () => {
      asks.push(Date.now())
      throw refusal(headers)
    }, INTERVAL, { backs: true })
    await vi.advanceTimersByTimeAsync(wait - INTERVAL)
    expect(asks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(asks).toHaveLength(2)
    expect(live.error.peek()).toEqual(refusal(headers))
    live.stop()
    leavePage()
  }
})

test("a live source that can't be reached is asked every 5 s still, as it never heard the asks, so it's found back soonest", async () => {
  const { poll } = await load()
  const asks: number[] = []
  const live = poll(async () => {
    asks.push(Date.now())
    throw new TypeError("Load failed")
  }, INTERVAL, { backs: true })
  await vi.advanceTimersByTimeAsync(10 * INTERVAL)
  expect(asks).toHaveLength(11)
  live.stop()
})

test("a live source abandoned mid-ask, as the page goes out of view, is asked at once on coming back", async () => {
  const { poll, setVisibility } = await load()
  const { made, f } = requests([undefined])
  const live = poll(f, INTERVAL, { backs: true })
  await vi.advanceTimersByTimeAsync(1_000)
  setVisibility("hidden")
  await vi.advanceTimersByTimeAsync(1_000)
  setVisibility("visible")
  await vi.advanceTimersByTimeAsync(0)
  expect(made).toHaveLength(2)
  live.stop()
})

//#region Immutable files

const URL = "/data/dining/MENUMENUMENU.json"

/**
 * A file loaded as a resource, with a cache in front of the network as the service worker keeps one: what it holds is
 * answered unless a request says cache: "reload", which fetches afresh and keeps the answer in its place
 */
const loadFiles = async (cached: unknown, network: () => unknown) => {
  const page = fakePage({ at: Date.UTC(2026, 9, 7, 16) })
  const cache = new Map([[URL, cached]])
  const inits: RequestInit[] = []
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    inits.push(init)
    if (init.cache !== "reload" && cache.has(url))
      return Response.json(cache.get(url))
    const answer = network()
    if (answer === undefined)
      throw new TypeError("Load failed")
    cache.set(url, answer)
    return Response.json(answer)
  })
  vi.spyOn(console, "error").mockImplementation(() => {})
  const { r } = await import("bruh/reactive")
  const { immutable, jsonOf } = await import("../../src/shell/observed.mts")
  /** A file of the URL given, started at once */
  const file = (url: string, onError?: (error: unknown) => void) => {
    const loaded = immutable(r(url), jsonOf(arrayOf()), onError)
    loaded.last.peek()
    return loaded
  }
  return { page, cache, inits, file }
}

test("a malformed copy a cache kept of a file is replaced from the network on the next try, and the file loads", async () =>
  fc.assert(fc.asyncProperty(fc.constantFrom({}, "<!doctype html>", null, 3), fc.nat(3), async (malformed, outage) => {
    let failures = outage
    const { cache, inits, file } = await loadFiles(malformed, () => failures-- > 0 ? undefined : [{ meal: "lunch" }])
    const errors: unknown[] = []
    const loading = file(URL, error => errors.push(error))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(loading.last.peek()?.value).toEqual([{ meal: "lunch" }])
    expect(cache.get(URL)).toEqual([{ meal: "lunch" }])
    expect(errors).toHaveLength(1 + outage)
    expect(inits.map(init => init.cache)).toEqual(["default", ...Array(1 + outage).fill("reload")])
    loading.stop()
  }))
)

test("retries back off, come at once when the page comes back into view, and stop once the file isn't wanted", async () => {
  const { page, inits, file } = await loadFiles(undefined, () => undefined)
  const loading = file("/data/dining/GONEGONEGONE.json")
  const tries = () => inits.length
  await vi.advanceTimersByTimeAsync(0)
  expect(tries()).toBe(1)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(tries()).toBe(2)
  page.setVisibility("hidden")
  page.setVisibility("visible")
  await vi.advanceTimersByTimeAsync(0)
  expect(tries()).toBe(3)
  // Away, nothing is tried
  page.setVisibility("hidden")
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(tries()).toBe(3)
  page.setVisibility("visible")
  await vi.advanceTimersByTimeAsync(0)
  expect(tries()).toBe(4)
  loading.stop()
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(tries()).toBe(4)
  expect(loading.error.peek()).toEqual(new TypeError("Load failed"))
})

//#endregion
