// What the laundry specs answer the pages with, none of it the Worker's or the vendor's: every room's counts as
// /api/laundry/rooms gives them, and a usual week as the nightly build writes it (src/laundry/model.mts), made from
// what was watched each hour so it's read back by the page's own `unpack`. And the build's hall with two laundry
// rooms, found by what it is

import type { BrowserContext, Page } from "@playwright/test"
import type { Counts, Summaries } from "../../../src/laundry/infer.mts"
import { type Usual, type Week, SLOTS, emptyStats, quantize } from "../../../src/laundry/model.mts"
import { roomAtSlug } from "../../../src/laundry/rooms.mts"
import type { Room } from "../../../src/laundry/upstream.mts"
import type { Places } from "../../../src/places/buildings.mts"
import { urlOf } from "../../../src/map/link.mts"
import { HOUR, localDay } from "../../../src/shared/time.mts"
import { routed } from "../support/contexts.mts"
import { named, patternOf } from "../support/data.mts"

/** Every room's counts, as the laundry page and the map both ask for them */
export const COUNTS = /\/api\/laundry\/rooms$/

const counts = (total: number, free: number, done = 0): Counts =>
  ({ total, free, done, out: 0 })

/**
 * The counts of some rooms as the Worker answers them: 2 of 6 washers and 1 of 5 dryers free in each, with a dryer
 * done, the answer made `madeAgo` ms ago and its rooms last seen `seenAgo` ms ago
 */
export const summariesOf = (now: number, rooms: readonly Room[], { madeAgo = 0, seenAgo = 60_000 } = {}): Summaries => ({
  at:    now - madeAgo,
  rooms: Object.fromEntries(rooms.map(({ id }) => [id, { at: now - seenAgo, washer: counts(6, 2), dryer: counts(5, 1, 1) }]))
})

/** Answers every ask for the rooms' counts with what `answer` gives for the nth, an error's status or the counts; says how many were asked */
export const routeCounts = (target: Page | BrowserContext, answer: (nth: number) => Summaries | number) => {
  let asked = 0
  return routed(target, COUNTS, route => {
    const given = answer(asked++)
    return typeof given === "number" ? route.fulfill({ status: given, body: "Down" }) : route.fulfill({ json: given })
  })
}

/**
 * A kind's usual week, each hour watched a hundred hours, so an hour's own word outweighs the room's average: `free`
 * machines of `total` free on average and one free `any` of the time, but in the hours of `at`, which have their own
 */
export const weekOf = (total: number, usual: { free: number, any: number }, at: Record<number, { free: number, any: number }> = {}): Week => {
  const stats = emptyStats()
  for (let slot = 0; slot < SLOTS; slot++) {
    const { free, any } = at[slot] ?? usual
    stats.weight[slot] = 100 * HOUR / 1000
    stats.free[slot] = free * stats.weight[slot]
    stats.any[slot] = any * stats.weight[slot]
  }
  return quantize(stats, total)
}

/** What a room of `total` machines usually is at an hour each is taken `taken` of, one free whenever they aren't all taken */
export const takenOf = (total: number, taken: number) =>
  ({ free: total * (1 - taken), any: 1 - taken ** total })

/** The usual file with some rooms' weeks, a kind's alike for both, as learned through yesterday */
export const usualOf = (now: number, rooms: Record<string, Week>): Usual =>
  ({ through: localDay(now - 24 * HOUR), rooms: Object.fromEntries(Object.entries(rooms).map(([id, week]) => [id, { washer: week, dryer: week }])) })

/** Answers the laundry page's usual file with another */
export const routeUsual = (target: Page | BrowserContext, usual: Usual) =>
  routed(target, patternOf("usual"), route => route.fulfill({ json: usual }))

/** The build's first hall with two laundry rooms or more, its place's path, and its rooms, or none where it has none */
export const sharedHall = (() => {
  const building = (named<Places>("places")?.buildings ?? []).find(({ rooms }) => (rooms?.length ?? 0) > 1)
  const rooms = (building?.rooms ?? []).flatMap(slug => roomAtSlug(slug) ?? [])
  return building && rooms.length > 1 ? { name: building.name, path: urlOf({ kind: "place", name: building.name }), rooms } : undefined
})()
