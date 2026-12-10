import { test, expect } from "vitest"
import fc from "fast-check"
import { readFile } from "node:fs/promises"
import { type Event, LINGER, daysFrom, gazetteerPlaceOf, isOn, pinPath, placeNames, placeOf, today, upcoming, whereOf } from "../../src/social/event.mts"
import { ALIASES } from "../../src/social/aliases.mts"
import type { Gazetteer } from "../../src/places/gazetteer.mts"
import { DAY, addDays, atClock, dayStart, localDay } from "../../src/shared/time.mts"

// A Wednesday in term, from which the moments here range years either way
const TODAY = "2026-10-07"

const { places: gazetteer }: Gazetteer = JSON.parse(await readFile(new URL("../fixtures/data/src/map/gazetteer.json", import.meta.url), "utf8"))

const event = (start: number, end: number, id = "x"): Event =>
  ({ id, title: "T", start, end, where: "", source: "pin", url: "" })

test("today's list has what's on the day and not long over, soonest first, whatever the day or the hour", () =>
  fc.assert(fc.property(
    // Any moment within a few years of now, so the days and the clock changes vary
    fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: 0, max: DAY - 1 }),
    fc.array(fc.record({ offset: fc.integer({ min: -3 * DAY, max: 3 * DAY }), length: fc.integer({ min: 0, max: 6 * 3_600_000 }) }), { maxLength: 12 }),
    (days, ms, items) => {
      const now = dayStart(TODAY) + days * DAY + ms
      const day = localDay(now)
      const events = items.map(({ offset, length }, i) => event(now + offset, now + offset + length, `e${i}`))
      const list = today(events, now)
      for (const [i, item] of list.entries()) {
        expect(localDay(item.start) <= day && localDay(item.end) >= day).toBe(true)
        expect(item.end + LINGER).toBeGreaterThan(now)
        if (i)
          expect(item.start).toBeGreaterThanOrEqual(list[i - 1].start)
      }
      for (const item of events)
        if (!list.includes(item))
          expect(item.end + LINGER <= now || localDay(item.start) > day || localDay(item.end) < day).toBe(true)
    }
  ))
)

test("an event over by more than the linger is off the list, one just over stays, and one later today is on it", () => {
  // Noon today, whenever today is, so what's an hour or two either side is still today
  const day = TODAY
  const now = dayStart(day) + 12 * 3_600_000
  expect(isOn(event(now - 3 * 3_600_000, now - LINGER - 1), day, now)).toBe(false)
  expect(isOn(event(now - 3 * 3_600_000, now - LINGER + 60_000), day, now)).toBe(true)
  expect(isOn(event(now + 60_000, now + 120_000), day, now)).toBe(true)
  expect(isOn(event(now + DAY, now + DAY + 120_000), day, now)).toBe(false)
})

test("a name resolves to the gazetteer place nearest campus of that name, and nothing to no place", () => {
  const names = placeNames(gazetteer)
  expect(names).toEqual([...new Set(names)])
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")))
  for (const name of names.slice(0, 50))
    expect(placeOf(gazetteer, name)).toMatchObject({ name })
  expect(placeOf(gazetteer, "Nowhere Hall")).toBeUndefined()
  expect(placeOf(gazetteer, undefined)).toBeUndefined()
  const thompson = placeOf(gazetteer, "Thompson Hall")!
  expect(thompson.lat).toBeCloseTo(43.136, 2)
  expect(thompson.lon).toBeCloseTo(-70.934, 2)
})

test("a pin's path is under /p/ with its id as it is", () => {
  expect(pinPath("abc-DEF_123")).toBe("/p/abc-DEF_123")
})

test("the days to come list each day after today that has something on, in order, soonest first, never today, and nothing past the days asked", () =>
  fc.assert(fc.property(
    fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: 0, max: DAY - 1 }), fc.integer({ min: 0, max: 21 }),
    fc.array(fc.record({ offset: fc.integer({ min: -3 * DAY, max: 25 * DAY }), length: fc.integer({ min: 0, max: 30 * 3_600_000 }) }), { maxLength: 16 }),
    (days, ms, ahead, items) => {
      const now = dayStart(TODAY) + days * DAY + ms
      const day = localDay(now)
      const events = items.map(({ offset, length }, i) => event(now + offset, now + offset + length, `e${i}`))
      const list = upcoming(events, now, ahead)
      for (const [i, { day: on, events: listed }] of list.entries()) {
        expect(on > day && on <= addDays(day, ahead)).toBe(true)
        expect(listed.length).toBeGreaterThan(0)
        if (i)
          expect(on > list[i - 1].day).toBe(true)
        for (const [j, item] of listed.entries()) {
          expect(isOn(item, on, now)).toBe(true)
          if (j)
            expect(item.start).toBeGreaterThanOrEqual(listed[j - 1].start)
        }
      }
      // Every event on a day within reach is listed under that day
      for (const item of events)
        for (let i = 1; i <= ahead; i++) {
          const on = addDays(day, i)
          if (isOn(item, on, now))
            expect(list.find(listed => listed.day === on)?.events).toContain(item)
        }
    }
  ))
)

test("a run of days lists every day in order, those with nothing on included, each with what's on it soonest first and nothing else, whatever the day, the hour or the clocks do", () =>
  fc.assert(fc.property(
    fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: 0, max: DAY - 1 }), fc.integer({ min: -2, max: 3 }), fc.integer({ min: 0, max: 10 }),
    fc.array(fc.record({ offset: fc.integer({ min: -3 * DAY, max: 12 * DAY }), length: fc.integer({ min: 0, max: 30 * 3_600_000 }) }), { maxLength: 16 }),
    (days, ms, from, length, items) => {
      const now = dayStart(TODAY) + days * DAY + ms
      const first = addDays(localDay(now), from)
      const events = items.map(({ offset, length }, i) => event(now + offset, now + offset + length, `e${i}`))
      const list = daysFrom(events, now, first, length)
      expect(list.map(({ day }) => day)).toEqual(Array.from({ length }, (_, i) => addDays(first, i)))
      for (const { day, events: listed } of list) {
        expect(listed).toEqual(events.filter(item => isOn(item, day, now)).sort((a, b) => a.start - b.start))
        for (const [j, item] of listed.entries())
          if (j)
            expect(item.start).toBeGreaterThanOrEqual(listed[j - 1].start)
      }
      // A place's week is the same days, from tomorrow, with nothing on left out
      expect(upcoming(events, now, length)).toEqual(daysFrom(events, now, addDays(localDay(now), 1), length).filter(({ events }) => events.length > 0))
    }
  ))
)

test("an event across midnight is on both days, and the days the clocks change are each one day, never two or none", () => {
  // The Sundays of 2026's fall back and 2027's spring forward, 25 and 23 hours long, each with an event late in it
  for (const [change, hours] of [["2026-11-01", 25], ["2027-03-14", 23]] as const) {
    const before = addDays(change, -1)
    expect(dayStart(addDays(change, 1)) - dayStart(change)).toBe(hours * 3_600_000)
    const late = event(atClock(change, "23:30"), atClock(addDays(change, 1), "00:30"), "late")
    const early = event(atClock(change, "00:30"), atClock(change, "01:30"), "early")
    const now = atClock(before, "12:00")
    const list = daysFrom([late, early], now, before, 4)
    expect(list.map(({ day }) => day)).toEqual([before, change, addDays(change, 1), addDays(change, 2)])
    expect(list.map(({ events }) => events.map(({ id }) => id))).toEqual([[], ["early", "late"], ["late"], []])
  }
})

//#region A place by its name as a link has it, typed or shared (MAP-06)

/** The gazetteer's names that are one place's whatever their case, so a name in another case means that place alone */
const OWN_NAMES = placeNames(gazetteer).filter((name, _, names) => names.filter(other => other.toLowerCase() === name.toLowerCase()).length === 1)

test("a place is found by its name exactly, the nearest the middle of campus of those by it", () =>
  fc.assert(fc.property(fc.constantFrom(...placeNames(gazetteer)), name => {
    expect(gazetteerPlaceOf(gazetteer, name)?.name).toBe(name)
    expect(gazetteerPlaceOf(gazetteer, `${name} that isn't`)).toBeUndefined()
  }))
)

test("[MAP-06] a place is found by its name in any case, as a link typed by hand has it", () =>
  fc.assert(fc.property(fc.constantFrom(...OWN_NAMES), fc.boolean(), (name, isLower) => {
    const place = gazetteerPlaceOf(gazetteer, name)
    expect(place?.name).toBe(name)
    expect(gazetteerPlaceOf(gazetteer, isLower ? name.toLowerCase() : name.toUpperCase())).toBe(place)
  }))
)

test("[MAP-06] a place is found by every other name it goes by, as MUB is the Memorial Union Building", () => {
  const known = Object.entries(ALIASES).filter(([alias, name]) => gazetteerPlaceOf(gazetteer, name) && !gazetteer.some(place => place.name === alias))
  expect(known.length).toBeGreaterThan(0)
  for (const [alias, name] of known)
    expect(gazetteerPlaceOf(gazetteer, alias), alias).toBe(gazetteerPlaceOf(gazetteer, name))
})

//#endregion

test("where an event is says its place once: whole where its where starts with it, and by its whole name where the registrar shortens it to a word and a room", () => {
  expect(whereOf({ place: "Kingsbury Hall", where: "Kingsbury N343" })).toBe("Kingsbury Hall N343")
  expect(whereOf({ place: "Spaulding Life Sciences", where: "Spaulding G25" })).toBe("Spaulding Life Sciences G25")
  expect(whereOf({ place: "Paul College", where: "Paul College 215" })).toBe("Paul College 215")
  expect(whereOf({ place: "Hamel Rec Center", where: "Studio 2" })).toBe("Hamel Rec Center · Studio 2")
  expect(whereOf({ place: "New Hampshire Hall", where: "New England Center" })).toBe("New Hampshire Hall · New England Center")
  expect(whereOf({ place: "Thompson Hall", where: "" })).toBe("Thompson Hall")
  expect(whereOf({ where: "behind the MUB" })).toBe("behind the MUB")
  expect(whereOf({ where: "" })).toBe("Place to be decided")
})
