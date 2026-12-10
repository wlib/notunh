// Durham's clock on a device set to any other: the day, a time of day, and a link's or a field's instant are Durham's
// whatever zone the device keeps, as a student abroad, or one whose phone is set wrong, sees the same times and the
// same today as one on campus. Node reads TZ anew each time it's set, so each property runs under each zone in turn

import { test, expect, afterEach } from "vitest"
import fc from "fast-check"
import { DAY, HOUR, TIME_ZONE, addDays, atClock, clockOf, dayStart, hhmm, isoOf, localDay, localHour, localMinutes, nextAt, offsetAt, weekday } from "../../src/shared/time.mts"
import { fieldOf, fromField } from "../../src/map/link.mts"

/** Where a device may be: a day behind Durham at times, hours ahead, a half hour off, and a day ahead */
const ZONES = ["America/Los_Angeles", "Europe/Berlin", "Asia/Kolkata", "Pacific/Kiritimati"]

const HOME = process.env.TZ
afterEach(() => {
  if (HOME === undefined)
    delete process.env.TZ
  else
    process.env.TZ = HOME
})

/** Runs something as a device in a zone would, giving what it made */
const inZone = <T,>(zone: string, run: () => T) => {
  process.env.TZ = zone
  return run()
}

/** Any moment of two years, and often one within hours of a clock change or a midnight, Durham's or the device's */
const instant = fc.oneof(
  fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2028, 0, 1) }),
  fc.constantFrom("2026-03-08", "2026-11-01", "2027-03-14", "2027-11-07", "2026-03-29", "2026-10-25", "2026-12-31", "2027-01-01")
    .chain(day => fc.integer({ min: -30 * HOUR, max: 30 * HOUR }).map(ms => Date.parse(`${day}T06:00:00Z`) + ms))
)

/** A time of day a clock shows, as "HH:MM" */
const time = fc.tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })).map(([hours, minutes]) => `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`)

/** Everything read off Durham's clock at a moment, and made from it, as one value to compare across devices */
const read = (ms: number, at: string) => {
  const day = localDay(ms)
  return {
    day,
    hour:    localHour(ms),
    minutes: localMinutes(ms),
    offset:  offsetAt(ms),
    start:   dayStart(day),
    clock:   clockOf(ms),
    iso:     isoOf(ms),
    hhmm:    hhmm(ms),
    weekday: weekday(day),
    at:      atClock(day, at),
    next:    nextAt(at, ms),
    field:   fieldOf(ms),
    back:    fromField(fieldOf(ms))
  }
}

test("the device's zone is the one set, so these are tests of devices elsewhere", () => {
  // Minutes behind UTC on a June day: Los Angeles 7 hours, Berlin 2 ahead, Kolkata 5 and a half, Kiritimati 14
  expect(ZONES.map(zone => inZone(zone, () => new Date(Date.UTC(2026, 5, 1)).getTimezoneOffset()))).toEqual([420, -120, -330, -840])
  expect(new Set(ZONES.map(zone => inZone(zone, () => new Date(Date.UTC(2026, 5, 1)).getTimezoneOffset()))).size).toBe(ZONES.length)
})

test("[G-03] a device in Los Angeles, Berlin, Kolkata, or Kiritimati reads Durham's day, hour, clock, and offset, and makes the same instant of a time of day, a link, and a field", () =>
  fc.assert(fc.property(instant, time, (ms, at) => {
    const durham = inZone(TIME_ZONE, () => read(ms, at))
    for (const zone of ZONES)
      expect(inZone(zone, () => read(ms, at)), zone).toEqual(durham)
  }))
)

test("[G-03] Durham's today is its own on every device, though the device's own day is the one before or after for hours of each day", () => {
  const devices = (ms: number) => ZONES.map(zone => inZone(zone, () => {
    const date = new Date(ms)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
  }))
  fc.assert(fc.property(instant, ms => {
    const today = inZone(TIME_ZONE, () => localDay(ms))
    for (const zone of ZONES)
      expect(inZone(zone, () => localDay(ms)), zone).toBe(today)
    // The device's own calendar is never further than a day from Durham's, which is why it mustn't be read
    for (const own of devices(ms))
      expect([addDays(today, -1), today, addDays(today, 1)]).toContain(own)
  }))
  // 11 PM in Durham is tomorrow already in Berlin, Kolkata, and Kiritimati
  const late = atClock("2026-10-20", "23:00")
  expect(devices(late).filter(own => own !== "2026-10-20")).toHaveLength(3)
})

test("a link's instant reads back as the field it came from on every device, an hour the clocks skip or repeat aside", () =>
  fc.assert(fc.property(instant, ms => {
    const minute = Math.floor(ms / 60_000) * 60_000
    for (const zone of [TIME_ZONE, ...ZONES]) {
      const back = inZone(zone, () => fromField(fieldOf(minute)))!
      // A time said twice the night the clocks fall back is either of two instants, an hour apart
      expect([0, HOUR, -HOUR], zone).toContain(back - minute)
      if (offsetAt(minute - 2 * HOUR) === offsetAt(minute + 2 * HOUR))
        expect(back, zone).toBe(minute)
    }
  }))
)

test("[G-04] the night the clocks spring forward, a stay from 1:59 AM for two hours ends at 4:59 AM by the clock, three hours on it, and every minute after 3 reads back as itself", () => {
  const from = atClock("2027-03-14", "01:59")
  const to = from + 2 * HOUR
  expect([clockOf(from), clockOf(to)]).toEqual(["1:59 AM", "4:59 AM"])
  expect(atClock("2027-03-14", "04:59")).toBe(to)
  for (const zone of [TIME_ZONE, ...ZONES])
    inZone(zone, () => {
      for (let minute = 3 * 60; minute < 24 * 60; minute += 7) {
        const at = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
        expect(hhmm(atClock("2027-03-14", at))).toBe(at)
        expect(fromField(`2027-03-14T${at}`)).toBe(atClock("2027-03-14", at))
      }
      expect(dayStart("2027-03-15") - dayStart("2027-03-14")).toBe(DAY - HOUR)
    })
})

/** The Sundays the clocks spring forward in Durham, the second of March, through the decade */
const springs = fc.integer({ min: 2026, max: 2035 }).map(year => {
  const first = new Date(Date.UTC(year, 2, 1)).getUTCDay()
  return `${year}-03-${String(1 + (7 - first) % 7 + 7).padStart(2, "0")}`
})

test.fails("[SHELL-08] a link at a time the clocks skip is the same moment by the clock after them, an hour on, never an hour before", () =>
  fc.assert(fc.property(springs, fc.integer({ min: 0, max: 59 }), (day, minutes) => {
    const mm = String(minutes).padStart(2, "0")
    // What already holds: the day is the one the clocks change on, and the hours either side read back as written
    expect(dayStart(addDays(day, 1)) - dayStart(day)).toBe(DAY - HOUR)
    expect(hhmm(fromField(`${day}T01:${mm}`)!)).toBe(`01:${mm}`)
    expect(hhmm(fromField(`${day}T03:${mm}`)!)).toBe(`03:${mm}`)
    // 2:30 AM isn't on the clock that night: it's 3:30 AM, or no time at all, and never 1:30
    const at = fromField(`${day}T02:${mm}`)
    if (at !== undefined)
      expect(hhmm(at)).toBe(`03:${mm}`)
  }))
)
