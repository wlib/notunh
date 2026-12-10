// The laundry page's word for what a room usually is this hour (usually in src/laundry/state.mts), from a usual week
// as the nightly build writes one (src/laundry/model.mts), loaded afresh in a fake page: a room whose machines are
// each taken most of an hour is usually busy then, and one whose machines mostly stand free is usually quiet

import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { type Usual, SLOTS, emptyStats, quantize, slotOf } from "../../src/laundry/model.mts"
import { ROOMS } from "../../src/laundry/rooms.mts"
import { HOUR, atClock } from "../../src/shared/time.mts"
import { fakePage, leavePage } from "../shell/page.mts"

// Each run loads the page's state afresh, which is slower than the pure properties
fc.configureGlobal({ numRuns: 25 })

afterEach(() => {
  leavePage()
  vi.doUnmock("../../src/shell/usage.tsx")
})

const [room] = ROOMS

/**
 * A kind's usual week of `total` machines, each taken a share of every hour, and another share of the hours given,
 * independently of the others, so one's free whenever they aren't all taken; watched a hundred hours each hour, so
 * an hour's own word outweighs the room's average
 */
const weekOf = (total: number, taken: number, at: Record<number, number> = {}) => {
  const stats = emptyStats()
  for (let slot = 0; slot < SLOTS; slot++) {
    const share = at[slot] ?? taken
    stats.weight[slot] = 100 * HOUR / 1000
    stats.free[slot] = total * (1 - share) * stats.weight[slot]
    stats.any[slot] = (1 - share ** total) * stats.weight[slot]
  }
  return quantize(stats, total)
}

/** The page's word for the room at an instant, with a usual week for its washers and its dryers */
const wordAt = async (at: number, week: ReturnType<typeof weekOf>) => {
  const usual: Usual = { through: "2026-01-01", rooms: { [room.id]: { washer: week, dryer: week } } }
  const page = fakePage({ at, data: { usual: "/src/laundry/usual.json" } })
  vi.stubGlobal("location", { reload: page.reload, pathname: "/laundry/", search: "" })
  vi.stubGlobal("history", { state: null, pushState: () => {} })
  vi.stubGlobal("navigator", { locks: page.locks, onLine: true })
  vi.spyOn(console, "error").mockImplementation(() => {})
  // Asking about usage draws its question in a document, which nothing here has or needs
  vi.doMock("../../src/shell/usage.tsx", () => ({ capture: () => {} }))
  vi.stubGlobal("fetch", async (url: string) => url.includes("usual.json") ? Response.json(usual) : new Response("", { status: 503 }))
  const { usually } = await import("../../src/laundry/state.mts")
  return usually(room.id, slotOf(at))
}

/** An instant of some week, a number of machines as a room has of a kind, and the share of an hour each is taken */
const anInstant = fc.integer({ min: 0, max: 7 * 24 * 60 }).map(minutes => atClock("2026-10-19", "00:00") + minutes * 60_000)
const machines  = fc.integer({ min: 2, max: 10 })

test("a room whose machines mostly stand free at an hour is usually quiet then", async () => {
  await fc.assert(fc.asyncProperty(anInstant, machines, fc.double({ min: 0, max: 0.3, noNaN: true }), async (at, total, taken) => {
    expect(await wordAt(at, weekOf(total, 0.5, { [slotOf(at)]: taken }))).toBe("quiet")
  }))
})

test("[LAUN-01] a room whose machines are each taken most of an hour is usually busy then, however many machines it has", async () => {
  await fc.assert(fc.asyncProperty(anInstant, machines, fc.double({ min: 0.8, max: 0.95, noNaN: true }), async (at, total, taken) => {
    // Quiet the rest of the week, and so not said to be quiet at this hour, as it isn't today
    const word = await wordAt(at, weekOf(total, 0.1, { [slotOf(at)]: taken }))
    expect(word).not.toBe("quiet")
    expect(word).toBe("busy")
  }))
})
