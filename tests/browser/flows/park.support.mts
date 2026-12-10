// Parking's pages as a person finds them, by role, label, and words: an area's page and the sheet of areas near a
// place; the build's parking areas, picked by what they are; UNH's holidays as a test names them, in place of the
// build's calendar; and the days parking's rules turn on, each made from the day it's asked on

import type { BrowserContext, Page } from "@playwright/test"
import { emptyIndex } from "../../../src/courses/course.mts"
import type { Area } from "../../../src/parking/model.mts"
import type { ParkingData } from "../../../src/parking/sources.mts"
import { WEEKDAYS } from "../../../src/parking/model.mts"
import { USNH_HOLIDAYS } from "../../../src/parking/holidays.mts"
import { fieldOf, urlOf } from "../../../src/map/link.mts"
import { type Day, addDays, dayStart, localDay, offsetAt, weekday } from "../../../src/shared/time.mts"
import { sheetOf } from "../support/camera.mts"
import { named, patternOf } from "../support/data.mts"

/** The build's parking areas */
export const areas: readonly Area[] = named<ParkingData>("parking")?.areas ?? []

/** A lot a route can start from whose permits are checked on weekdays alone, with no meters: open to all on a holiday */
export const weekdayLot = areas.find(area => !area.guessed && !area.always && !area.zone && area.permits.length > 0)

/** Meters that charge on weekdays alone, from the morning to the evening, at a place a route can start from */
export const weekdayMeters = areas.find(area => !area.guessed && !area.permits.length && area.zone?.paid.length === 1 && `${area.zone.paid[0].days}` === `${WEEKDAYS}`)

/** An area whose id has a capital letter, which a link typed by hand may not */
export const capitalized = areas.find(area => area.id !== area.id.toLocaleLowerCase() && !areas.some(other => other !== area && other.id.toLocaleLowerCase() === area.id.toLocaleLowerCase()))

/** An area's page, for a stay where one's given, each end a Durham instant */
export const areaPath = (area: Pick<Area, "id">, stay?: { from: number, to: number }) =>
  urlOf({ kind: "area", id: area.id, stay })

/** A link's query for a stay, as typed, whether or not it makes sense */
export const stayQuery = (from: number, to: number) =>
  `?arrive=${fieldOf(from)}&leave=${fieldOf(to)}`

/**
 * Answers the courses' index with one that has no terms and these UNH holidays, none unless given, so a weekday is a
 * weekday whatever UNH's calendar says this year, and a holiday is one a test chose; USNH's, which the app keeps
 * itself (src/parking/holidays.mts), weekdayAfter steps over
 */
export const routeHolidays = (target: Page | BrowserContext, holidays: readonly Day[] = []) => {
  const index = emptyIndex()
  return target.route(patternOf("courses"), route => route.fulfill({ json: { ...index, calendar: { ...index.calendar, holidays } } }))
}

/** The next weekday after a day that isn't one of USNH's holidays */
export const weekdayAfter = (day: Day) => {
  let next = addDays(day, 1)
  while (weekday(next) > 4 || next in USNH_HOLIDAYS.days)
    next = addDays(next, 1)
  return next
}

/** The next day from a day on which the clocks go forward, when an hour of the night is skipped */
export const springForward = (from: Day) => {
  let day = from
  while (offsetAt(dayStart(addDays(day, 1))) - offsetAt(dayStart(day)) !== 3_600_000 && offsetAt(dayStart(day)) - offsetAt(dayStart(addDays(day, 1))) !== 3_600_000 || day.slice(5, 7) !== "03")
    day = addDays(day, 1)
  return day
}

/** The fourth Thursday of a year's November, Thanksgiving */
export const thanksgiving = (year: number): Day => {
  let day: Day = `${year}-11-01`
  while (weekday(day) !== 3)
    day = addDays(day, 1)
  return addDays(day, 21)
}

export { localDay }

/** Parking's pages: an area's, and the sheet of areas near a place */
export const parking = (page: Page) => {
  const panel = sheetOf(page)
  return {
    panel,
    heading:  panel.getByRole("heading", { level: 1 }),
    /** An area's page: "Your stay · Tue, Dec 8, 12:00 – 2:00 PM" */
    stay:     panel.getByRole("paragraph").filter({ hasText: /^Your stay · / }),
    /** An area's verdict in a word or a few: "Fits", "Doesn't fit", or "Winter ban may apply" */
    headline: panel.getByText(/^(Fits|Doesn't fit|Winter ban may apply)$/),
    /** An area's verdict in full: why, from when, what changes next, and what it costs, found by how its reason starts */
    facts:    (reason: string | RegExp) => panel.getByRole("paragraph").filter({ hasText: reason }).filter({ hasNot: page.getByRole("link") }),
    /** The sheet's line of what's asked, which opens its fields */
    change:   panel.getByText("Change", { exact: true }),
    arrive:   panel.getByLabel("Arrive"),
    leave:    panel.getByLabel("Leave"),
    purpose:  panel.getByLabel("For", { exact: true }),
    /** The areas the sheet ranks, the best first, each a button that opens its page */
    rows:     panel.getByRole("list", { name: "Parking areas" }).getByRole("listitem"),
    /** Anything the page says of itself aside: a notice of what it couldn't do as asked */
    said:     panel.getByRole("status").or(panel.getByRole("alert")).or(panel.getByRole("note"))
  }
}
