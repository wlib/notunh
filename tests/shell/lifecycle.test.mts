import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { HOUR, localDay } from "../../src/shared/time.mts"
import { fakePage, headOf, leavePage } from "./page.mts"

afterEach(leavePage)

/** A fresh page loaded at a time, with the lifecycle module watching it, and sessionStorage as the tab's last page left it */
const load = async (at: number, visibilityState: DocumentVisibilityState = "visible", session: Record<string, string> = {}, navigation: NavigationTimingType = "navigate") => {
  const page = fakePage({ at, visibilityState, session, navigation })
  return { ...page, ...await import("../../src/shell/lifecycle.mts") }
}

// Through 2026, so across days, daylight saving, and the year
const times = fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) })

const steps = fc.array(
  fc.oneof(
    fc.constant({ kind: "hide" as const }),
    fc.constant({ kind: "show" as const }),
    fc.constant({ kind: "restore" as const }),
    fc.record({ kind: fc.constant("wait" as const), ms: fc.oneof(fc.integer({ min: 0, max: 10 * 60_000 }), fc.integer({ min: 0, max: 3 * HOUR })) })
  ),
  { maxLength: 20 }
)

test("coming back reloads after an hour away or on a new day, and otherwise marks when, with no mark while away", async () => {
  await fc.assert(fc.asyncProperty(times, steps, async (loadedAt, steps) => {
    const page = await load(loadedAt)
    let hiddenAt: number | undefined
    let since: number | undefined = loadedAt
    for (const step of steps) {
      if (step.kind === "wait") {
        await vi.advanceTimersByTimeAsync(step.ms)
        continue
      }
      if (step.kind === "hide") {
        page.setVisibility("hidden")
        hiddenAt ??= Date.now()
        since = undefined
      }
      else {
        if (step.kind === "show")
          page.setVisibility("visible")
        else
          page.restore()
        if (hiddenAt !== undefined) {
          const isLongAway = Date.now() - hiddenAt >= HOUR || localDay(Date.now()) !== localDay(hiddenAt)
          hiddenAt = undefined
          if (isLongAway) {
            expect(page.reload).toHaveBeenCalledTimes(1)
            return
          }
          since = Date.now()
        }
      }
      expect(page.reload).not.toHaveBeenCalled()
      expect(page.visibleSince.peek()).toBe(since)
      expect(page.isVisible.peek()).toBe(since !== undefined)
    }
  }), { numRuns: 30 })
})

test("the clock ticks every 15 s while in view and on coming back, holding while away, and today follows it, reaching dependents only on a new day", async () => {
  await fc.assert(fc.asyncProperty(times, steps, async (loadedAt, steps) => {
    const page = await load(loadedAt)
    const { watch } = await import("bruh/reactive")
    const days: string[] = []
    watch([page.today], () => void days.push(page.today.value))
    await vi.advanceTimersByTimeAsync(0)
    let hiddenAt: number | undefined
    for (const step of steps) {
      if (step.kind === "wait")
        await vi.advanceTimersByTimeAsync(step.ms)
      else {
        if (step.kind === "restore")
          page.restore()
        else
          page.setVisibility(step.kind === "hide" ? "hidden" : "visible")
        hiddenAt = step.kind === "hide" ? hiddenAt ?? Date.now() : undefined
        await vi.advanceTimersByTimeAsync(0)
        if (page.reload.mock.calls.length)
          return
      }
      const now = page.now.peek()
      // Away, it holds what it was as the page went, as nothing runs to tick it
      const seen = hiddenAt ?? Date.now()
      expect(seen - now).toBeGreaterThanOrEqual(0)
      expect(seen - now).toBeLessThan(page.TICK_MS)
      // Just back, the clock says so at once
      if (page.visibleSince.peek() === Date.now())
        expect(now).toBe(Date.now())
      expect(page.today.peek()).toBe(localDay(now))
      expect(days.at(-1)).toBe(localDay(now))
      expect(days.every((day, i) => i === 0 || day !== days[i - 1])).toBe(true)
    }
  }), { numRuns: 30 })
})

test("a page loaded out of view counts as away since it loaded", async () => {
  const loadedAt = Date.UTC(2026, 9, 7, 16)
  const page = await load(loadedAt, "hidden")
  expect(page.visibleSince.peek()).toBeUndefined()
  expect(page.isVisible.peek()).toBe(false)
  vi.advanceTimersByTime(HOUR)
  page.setVisibility("visible")
  expect(page.reload).toHaveBeenCalledTimes(1)

  const brief = await load(loadedAt, "hidden")
  vi.advanceTimersByTime(60_000)
  brief.setVisibility("visible")
  expect(brief.reload).not.toHaveBeenCalled()
  expect(brief.visibleSince.peek()).toBe(loadedAt + 60_000)
  expect(brief.isVisible.peek()).toBe(true)
})

test("a page busy on coming back from long away, as on a bus, isn't reloaded until it's free and out of view", async () => {
  const page = await load(Date.UTC(2026, 9, 7, 16))
  page.isBusy.value = true
  page.setVisibility("hidden")
  vi.advanceTimersByTime(2 * HOUR)
  page.setVisibility("visible")
  expect(page.reload).not.toHaveBeenCalled()
  expect(page.isVisible.peek()).toBe(true)
  expect(page.visibleSince.peek()).toBe(Date.now())
  page.isBusy.value = false
  await vi.advanceTimersByTimeAsync(0)
  expect(page.reload).not.toHaveBeenCalled()
  page.setVisibility("hidden")
  await vi.advanceTimersByTimeAsync(0)
  expect(page.reload).toHaveBeenCalledOnce()
})

test("newer code waits while the page is busy, as on a bus, and comes in once it's not and out of view", async () => {
  const page = await load(Date.UTC(2026, 9, 7, 16))
  const { receive } = await import("../../src/shell/build.mts")
  page.isBusy.value = true
  page.setVisibility("hidden")
  receive(headOf({}, ["/assets/index-BBBBBBBB.js"]))
  await vi.advanceTimersByTimeAsync(0)
  expect(page.reload).not.toHaveBeenCalled()
  page.isBusy.value = false
  await vi.advanceTimersByTimeAsync(0)
  expect(page.reload).toHaveBeenCalledOnce()
})

test("newer code reloads the page once it's out of view, whether it came in view or out, and never in view", async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.array(fc.boolean(), { maxLength: 6 }), async (isHiddenFirst, visibility) => {
    const page = await load(Date.UTC(2026, 9, 7, 16))
    const { receive } = await import("../../src/shell/build.mts")
    if (isHiddenFirst)
      page.setVisibility("hidden")
    receive(headOf({}, ["/assets/index-BBBBBBBB.js"]))
    await vi.advanceTimersByTimeAsync(0)
    let isHidden = isHiddenFirst
    for (const isVisible of visibility) {
      if (!isHidden) {
        expect(page.reload).not.toHaveBeenCalled()
        page.setVisibility(isVisible ? "visible" : "hidden")
        isHidden = !isVisible
        await vi.advanceTimersByTimeAsync(0)
      }
    }
    expect(page.reload.mock.calls.length).toBe(isHidden ? 1 : 0)
  }))
})

test("a load begins a visit opened anew or after long enough away, continues one sooner, and is left over only reloaded, as putting the page away marks", async () => {
  await fc.assert(fc.asyncProperty(
    times,
    fc.option(fc.option(fc.oneof(fc.integer({ min: 0, max: HOUR - 1 }), fc.integer({ min: 0, max: 3 * HOUR })), { nil: undefined }), { nil: null }),
    fc.constantFrom<NavigationTimingType>("navigate", "reload", "back_forward"),
    async (at, away, navigation) => {
      // null for a tab with no page before, undefined for a page that left while in view, else how long it was away
      const session: Record<string, string> = away === null ? {} : { visit: JSON.stringify(away === undefined ? {} : { left: at - away }) }
      const page = await load(at, "visible", session, navigation)
      const isLongAway = away !== null && away !== undefined && (away >= HOUR || localDay(at - away) !== localDay(at))
      expect(page.isNewVisit).toBe(away === null || isLongAway)
      // A link, or an address typed, after long away is asked for, unlike the page a reload keeps
      expect(page.isLeftOver).toBe(isLongAway && navigation === "reload")
      expect(page.sessionStorage.get("visit")).toBe("{}")

      page.setVisibility("hidden")
      expect(JSON.parse(page.sessionStorage.get("visit")!)).toEqual({ left: at })
      page.setVisibility("visible")
      expect(page.sessionStorage.get("visit")).toBe("{}")
    }
  ), { numRuns: 50 })
})

test("a page reloaded out of view within a visit, as for newer code, has been away since the page before it was put away", async () => {
  await fc.assert(fc.asyncProperty(times, fc.integer({ min: 0, max: HOUR - 1 }), fc.integer({ min: 0, max: 2 * HOUR }), async (at, before, after) => {
    const left = at - before
    const page = await load(at, "hidden", { visit: JSON.stringify({ left }) }, "reload")
    expect(page.isNewVisit).toBe(localDay(left) !== localDay(at))
    expect(JSON.parse(page.sessionStorage.get("visit")!)).toEqual({ left: page.isNewVisit ? at : left })
    await vi.advanceTimersByTimeAsync(after)
    page.setVisibility("visible")
    const since = page.isNewVisit ? at : left
    const isLongAway = Date.now() - since >= HOUR || localDay(Date.now()) !== localDay(since)
    expect(page.reload.mock.calls.length).toBe(isLongAway ? 1 : 0)
  }), { numRuns: 50 })
})

/** What a page might carry over a reload, by key */
const carriedValues = fc.dictionary(fc.string({ minLength: 1 }), fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.dictionary(fc.string(), fc.string())), { maxKeys: 5 })

test("[SHELL-01] what's carried is handed on at a reload for newer code, as it is then, and taken up once by the page that loads", async () => {
  await fc.assert(fc.asyncProperty(carriedValues, carriedValues, async (loaded, left) => {
    const page = await load(Date.UTC(2026, 9, 7, 16))
    const { receive } = await import("../../src/shell/build.mts")
    const now = new Map(Object.entries(loaded))
    for (const key of Object.keys(loaded))
      expect(page.carried(key, () => now.get(key))).toBeUndefined()
    for (const [key, value] of Object.entries(left))
      if (now.has(key))
        now.set(key, value)
    receive(headOf({}, ["/assets/index-BBBBBBBB.js"]))
    page.setVisibility("hidden")
    await vi.advanceTimersByTimeAsync(0)
    expect(page.reload).toHaveBeenCalledOnce()
    const session = Object.fromEntries(page.sessionStorage)
    leavePage()

    const next = await load(Date.UTC(2026, 9, 7, 16, 1), "hidden", session, "reload")
    for (const [key, value] of now) {
      expect(next.carried(key, () => undefined)).toEqual(value)
      expect(next.carried(key, () => undefined)).toBeUndefined()
    }
    expect(next.sessionStorage.has("carried")).toBe(false)
  }), { numRuns: 30 })
})

test("a reload for a fresh start, after long away, carries nothing over", async () => {
  const page = await load(Date.UTC(2026, 9, 7, 16))
  page.carried("search", () => "Kingsb")
  page.setVisibility("hidden")
  vi.advanceTimersByTime(2 * HOUR)
  page.setVisibility("visible")
  expect(page.reload).toHaveBeenCalledOnce()
  expect(page.sessionStorage.has("carried")).toBe(false)
})
