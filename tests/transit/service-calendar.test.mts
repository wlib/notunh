// The timetable's service calendar, from UNH's GTFS to the day a bus runs: what calendar.txt and calendar_dates.txt
// say, converted (scripts/map/convert.mts) and read (`isServiceActive`, src/transit/feed.mts), is what GTFS means,
// for any calendar. So a day the timetable runs buses that UNH doesn't, as BUS-09's Christmas and MLK Day, is in the
// feed UNH publishes, not in how it's read

import { test, expect } from "vitest"
import fc from "fast-check"
import { type Row, convert } from "../../scripts/map/convert.mts"
import { isServiceActive } from "../../src/transit/feed.mts"
import { addDays, weekday } from "../../src/shared/time.mts"

const COLUMNS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]

/** A day in two years, as a Day and as GTFS writes it */
const day = fc.integer({ min: 0, max: 730 }).map(n => addDays("2026-01-01", n))
const gtfsOf = (day: string) =>
  day.replaceAll("-", "")

/**
 * A service: the weekdays it runs on, from one day to another, and days added and removed, none both, as GTFS
 * allows; or a service with no weekly calendar at all, only its added days, as a holiday's is
 */
const service = fc.record({
  weekdays: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
  from:     day,
  to:       day,
  hasWeeks: fc.boolean(),
  changed:  fc.uniqueArray(fc.tuple(day, fc.boolean()), { selector: ([day]) => day, maxLength: 6 })
})

test("a service runs on a day as UNH's GTFS calendar and its exceptions say, whatever they are", () =>
  fc.assert(fc.property(fc.array(service, { minLength: 1, maxLength: 4 }), day, (services, asked) => {
    const ids = services.map((_, i) => `S${i}`)
    const tables: Record<string, Row[]> = {
      "calendar.txt":       services.flatMap(({ weekdays, from, to, hasWeeks }, i) => hasWeeks
        ? [{ service_id: ids[i], ...Object.fromEntries(COLUMNS.map((column, n) => [column, weekdays[n] ? "1" : "0"])), start_date: gtfsOf(from), end_date: gtfsOf(to) }]
        : []),
      "calendar_dates.txt": services.flatMap(({ changed }, i) => changed.map(([day, isAdded]) => ({ service_id: ids[i], date: gtfsOf(day), exception_type: isAdded ? "1" : "2" })))
    }
    const feed = convert(name => tables[name] ?? [])
    services.forEach(({ weekdays, from, to, hasWeeks, changed }, i) => {
      const exception = changed.find(([day]) => day === asked)
      const runs = exception ? exception[1] : hasWeeks && asked >= from && asked <= to && weekdays[weekday(asked)]
      expect(isServiceActive(feed.services[ids[i]], asked), `${ids[i]} on ${asked}`).toBe(runs)
    })
  }))
)
