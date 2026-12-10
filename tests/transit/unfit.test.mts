// The timetable a page loads (src/transit/feed.mts) when some of it doesn't fit: our own data with an item missing
// a field, as a build gone wrong or a half-written file gives, keeps what fits and never hands the page a trip it
// would throw on

import { test, expect } from "vitest"
import fc from "fast-check"
import { type Trip, loadFeed } from "../../src/transit/feed.mts"

const STOPS = [0, 1, 2, 3].map(i => ({ id: `s${i}`, name: `Stop ${i}`, lat: 43.13 + i / 1000, lon: -70.93 }))

const trip = (id: number): Trip =>
  ({ id: `t${id}`, route: "r", service: "weekday", headsign: "Campus", shape: "shape", stops: [0, 1, 2, 3], times: [0, 60, 120, 180].map(s => 8 * 3600 + id * 600 + s), timepoints: [0] })

/** A timetable as the build writes it, of some trips */
const feedOf = (trips: unknown[]) => ({
  version:  "2026-10-17",
  start:    "2026-08-24",
  end:      "2026-12-18",
  routes:   [{ id: "r", name: "4A", longName: "Campus Connector", color: "#2255aa" }],
  stops:    STOPS,
  services: { weekday: { days: [true, true, true, true, true, false, false], start: "2026-08-24", end: "2026-12-18", added: [], removed: [] } },
  trips,
  shapes:   { shape: STOPS.map(({ lon, lat }) => [lon, lat]) }
})

/** What a trip may lack: a field a page reads of every trip */
const lacking = fc.constantFrom<keyof Trip>("stops", "times", "route", "service")

/** Some trips, each whole or lacking a field, at least one of each */
const trips = fc.array(fc.option(lacking, { nil: undefined }), { minLength: 2, maxLength: 12 })
  .filter(lacks => lacks.includes(undefined) && lacks.some(lack => lack !== undefined))

test("a timetable whose trips are all whole loads with every one, its routes found by id", async () => {
  const feed = await loadFeed(Response.json(feedOf([trip(0), trip(1)])))
  expect(feed.trips.map(({ id }) => id)).toEqual(["t0", "t1"])
  expect(feed.routesById.get("r")?.name).toBe("4A")
})

test("[LOAD-10] a timetable with trips missing a field loads with the trips that fit, and none that don't", () =>
  fc.assert(fc.asyncProperty(trips, async lacks => {
    const given = lacks.map((lack, i) => {
      const whole = trip(i)
      return lack === undefined ? whole : Object.fromEntries(Object.entries(whole).filter(([key]) => key !== lack))
    })
    // What already holds: the file is read, whatever its trips are
    const feed = await loadFeed(Response.json(feedOf(given)))
    expect(feed.stops).toHaveLength(STOPS.length)
    expect(feed.trips.map(({ id }) => id)).toEqual(lacks.flatMap((lack, i) => lack === undefined ? [`t${i}`] : []))
    for (const { stops, times } of feed.trips)
      expect([Array.isArray(stops), Array.isArray(times)]).toEqual([true, true])
  }))
)
