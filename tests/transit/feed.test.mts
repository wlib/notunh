import { test, expect } from "vitest"
import fc from "fast-check"
import { canAlight, canBoard, hasEnded, isServiceActive, riderName, scheduledFrom, serviceDayStart, tripBase, type Service, type Trip } from "../../src/transit/feed.mts"
import { HOUR, addDays, localDay, weekday } from "../../src/shared/time.mts"

const day = fc
  .date({ min: new Date("2000-01-01T12:00:00Z"), max: new Date("2099-12-31T12:00:00Z"), noInvalidDate: true })
  .map(date => date.toISOString().slice(0, 10))

test("a service day's noon is on that day in Durham", () =>
  fc.assert(fc.property(day, d => {
    expect(localDay(serviceDayStart(d) + 12 * HOUR)).toBe(d)
  }))
)

const service = fc.record({
  days:    fc.nat({ max: 127 }),
  start:   day,
  end:     day,
  added:   fc.array(day, { maxLength: 3 }),
  removed: fc.array(day, { maxLength: 3 })
})

test("isServiceActive: removed beats added beats the weekly calendar", () =>
  fc.assert(fc.property(service, day, (service: Service, d) => {
    const expected =
      service.removed.includes(d) ? false :
      service.added.includes(d)   ? true :
      d >= service.start && d <= service.end && (service.days & (1 << weekday(d))) !== 0
    expect(isServiceActive(service, d)).toBe(expected)
  }))
)

//#region A stop's departures, as its page lists them

const DAILY: Service = { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] }

/** A timetable of a few stops and trips that may loop back through a stop, let nobody on at some, and run on one of two services */
const timetable = fc.record({
  trips: fc.array(fc.record({
    stops:    fc.array(fc.nat(4), { minLength: 2, maxLength: 6 }),
    first:    fc.integer({ min: 0, max: 26 * 3600 }),
    gaps:     fc.array(fc.integer({ min: 0, max: 900 }), { minLength: 6, maxLength: 6 }),
    noPickup: fc.uniqueArray(fc.nat(5), { maxLength: 2 }),
    isDaily:  fc.boolean()
  }), { minLength: 1, maxLength: 8 }),
  weekdays: fc.nat({ max: 127 })
}).map(({ trips, weekdays }) => ({
  services: { daily: DAILY, some: { ...DAILY, days: weekdays } } as Record<string, Service>,
  trips: trips.map(({ stops, first, gaps, noPickup, isDaily }, i): Trip => ({
    id: `T${i}`, route: `R${i % 2}`, service: isDaily ? "daily" : "some", headsign: `Toward ${i}`, shape: "", timepoints: [],
    stops, times: stops.map((_, position) => first + gaps.slice(0, position).reduce((sum, gap) => sum + gap, 0)), noPickup
  }))
}))

/** An instant in a year of days, and a few hours on from it */
const span = fc.tuple(fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) }), fc.integer({ min: 1, max: 6 * HOUR }))

test("a stop's departures are every bus someone can board there in the span, on a day its service runs, soonest first, each its own trip's", () =>
  fc.assert(fc.property(timetable, fc.nat(4), span, (feed, stop, [from, length]) => {
    const to = from + length
    const listed = scheduledFrom(feed, stop, from, to)
    for (const { trip, at } of listed) {
      expect(at).toBeGreaterThanOrEqual(from)
      expect(at).toBeLessThan(to)
      // Its own trip leaves this stop then, from a position someone can get on at, on a service day that runs it
      expect(trip.stops.some((s, position) =>
        s === stop && canBoard(trip, position) &&
        [-1, 0, 1].some(offset => {
          const day = addDays(localDay(at), offset)
          return isServiceActive(feed.services[trip.service], day) && serviceDayStart(day) + trip.times[position] * 1000 === at
        })
      )).toBe(true)
    }
    expect(listed.map(({ at }) => at)).toEqual(listed.map(({ at }) => at).sort((a, b) => a - b))
    // And none is left out: every boardable visit of every day near the span that falls in it
    let expected = 0
    for (let day = addDays(localDay(from), -2); day <= addDays(localDay(to), 1); day = addDays(day, 1))
      for (const trip of feed.trips)
        if (isServiceActive(feed.services[trip.service], day))
          expected += trip.stops.filter((s, position) => {
            const at = serviceDayStart(day) + trip.times[position] * 1000
            return s === stop && canBoard(trip, position) && at >= from && at < to
          }).length
    expect(listed).toHaveLength(expected)
  }))
)

test("a spring-forward Sunday departure can leave before civil midnight on Saturday", () => {
  const trip: Trip = { id: "T0", route: "R0", service: "sunday", headsign: "Toward 0", shape: "", timepoints: [], stops: [0, 1], times: [0, 600] }
  const feed = { services: { sunday: { ...DAILY, days: 1 << 6 } }, trips: [trip] }
  const at = Date.parse("2026-03-08T04:00:00Z")
  expect(scheduledFrom(feed, 0, at - HOUR, at + 1)).toEqual([{ trip, at }])
  expect(tripBase(feed, trip, at / 1000)).toBe(at / 1000)
})

test("nobody boards at a trip's last stop or gets off at its first, nor where the timetable says not, and everywhere else they may", () =>
  fc.assert(fc.property(timetable, ({ trips }) => {
    for (const trip of trips) {
      const last = trip.stops.length - 1
      expect(canBoard(trip, last)).toBe(false)
      expect(canAlight(trip, 0)).toBe(false)
      trip.stops.forEach((_, position) => {
        expect(canBoard(trip, position)).toBe(position < last && !trip.noPickup!.includes(position))
        expect(canAlight(trip, position)).toBe(position > 0)
      })
    }
  }))
)

test("a trip uses its nearest eligible service day, including overnight service", () =>
  fc.assert(fc.property(timetable, fc.integer({ min: Date.UTC(2026, 0, 1) / 1000, max: Date.UTC(2027, 0, 1) / 1000 }), (feed, at) => {
    const today = localDay(at * 1000)
    for (const trip of feed.trips) {
      const bases = [addDays(today, -1), today, addDays(today, 1)]
        .filter(day => day <= today || serviceDayStart(day) <= at * 1000)
        .filter(day => isServiceActive(feed.services[trip.service], day))
        .map(day => serviceDayStart(day) / 1000)
      const base = tripBase(feed, trip, at)
      if (!bases.length)
        expect(base).toBeUndefined()
      else {
        const offset = (base: number) => Math.max(0, base + trip.times[0] - at, at - base - trip.times.at(-1)!)
        expect(bases).toContain(base)
        expect(offset(base!)).toBe(Math.min(...bases.map(offset)))
      }
    }
  }))
)

//#endregion

test("a day is past the timetable exactly when it's after the timetable's last day", () =>
  fc.assert(fc.property(day, day, (end, d) => {
    expect(hasEnded({ end }, d)).toBe(d > end)
  }))
)

test("a stop's name as riders are told it is without the timetable's Arrivals Only, and otherwise as the timetable has it", () => {
  for (const name of ["McConnell Hall Arrivals Only", "McConnell Hall - Arrivals Only", "McConnell Hall (Arrivals only)", "McConnell Hall ARRIVALS ONLY "])
    expect(riderName(name)).toBe("McConnell Hall")
  fc.assert(fc.property(fc.string().filter(name => !/arrivals only/i.test(name)), name => {
    expect(riderName(`${name} Arrivals Only`)).toBe(name.trimEnd().replace(/[\s(–-]*$/, ""))
    expect(riderName(name)).toBe(name)
  }))
})
