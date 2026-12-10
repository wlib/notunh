// What the courses' specs answer the pages with, and how they find things on them: the build's terms as of now, all
// moved by the same whole weeks so the year keeps its shape, the fall's finals a week after its classes and the
// spring a month after those (`shiftedYear`, of support/data.mts' `shiftedTerm` a term at a time), with the
// calendar's dates moved with them; sections of the build picked by what they are, and ones made up where the build
// has none of a kind; the rooms to book as of now; and a section's row, a page's lines, and My courses, by role and
// words

import type { BrowserContext, Page } from "@playwright/test"
import type { Calendar, TermDates } from "../../../src/courses/calendar.mts"
import { emptyCalendar } from "../../../src/courses/calendar.mts"
import { type CoursesIndex, type Meeting, type Section, type TermFile, codeOf, courseOf } from "../../../src/courses/course.mts"
import type { Booking, RoomsData, Space } from "../../../src/courses/bookings.mts"
import { patternsOf } from "../../../src/courses/saved.mts"
import { type Day, HOUR, addDays, atClock, daysBetween, localDay, weekday } from "../../../src/shared/time.mts"
import { sheetOf } from "../support/camera.mts"
import { file, named, patternOf, shiftedTerm, terms } from "../support/data.mts"
import type { PrereqsIndex } from "../../../src/programs/prereqs.mts"
import type { Programs } from "../../../src/programs/program.mts"

export { terms }

/** A term of the build with its sections, as support/data.mts reads them */
export type BuildTerm = typeof terms[number]

/** The build's calendar, whose terms' dates are moved with them */
const built = named<CoursesIndex>("courses")?.calendar ?? emptyCalendar()

/** A year as of now: the courses' index, each term's file by its path, each term as moved, and how many days they moved */
export type ShiftedYear = { index: CoursesIndex, files: Record<string, TermFile>, terms: (BuildTerm & { dates: TermDates })[], shift: number }

/**
 * The build's terms as of now, every one moved by the same whole weeks, so the week that was `week` weeks into the
 * first is this one and each class keeps its weekday. The calendar has each term's own dates, moved, and nothing
 * else: no holidays, which wouldn't fall where the weeks moved to, unless `calendar` gives some. `edit` changes a
 * term's sections before they're served, to put in one the build lacks
 */
export const shiftedYear = (now: number, week = 7, { calendar = {}, edit = (_code: string, sections: Section[]) => sections }: { calendar?: Partial<Calendar>, edit?: (code: string, sections: Section[]) => Section[] } = {}): ShiftedYear | undefined => {
  const [first] = terms
  if (!first)
    return
  const mondayOf = (day: Day) => addDays(day, -weekday(day))
  const shift = daysBetween(addDays(mondayOf(first.from), week * 7), mondayOf(localDay(now)))
  const moved = (day: Day) => addDays(day, shift)
  const year: ShiftedYear = { index: { built: now, calendar: { ...emptyCalendar(), fetched: now, ...calendar }, terms: [], files: [] }, files: {}, terms: [], shift }
  for (const term of terms) {
    // The week of this term that's this one, for it to move as far as the first does
    const one = shiftedTerm(now, term, daysBetween(mondayOf(term.from), mondayOf(addDays(localDay(now), -shift))) / 7)!
    const file = `/data/courses/shifted-${term.code}.json`
    const sections = edit(term.code, one.file.sections)
    const { name, start, end, finals, reading = [] } = built.terms[term.code] ?? { name: term.name }
    const dates: TermDates = { name, ...start && { start: moved(start) }, ...end && { end: moved(end) }, ...finals && { finals: [moved(finals[0]), moved(finals[1])] }, reading: reading.map(moved) }
    year.index.calendar.terms[term.code] = dates
    year.index.terms.push({ ...one.index.terms[0], sections: sections.length, file })
    year.index.files.push(file)
    year.files[file] = { code: term.code, sections }
    year.terms.push({ ...term, from: moved(term.from), to: moved(term.to), sections, dates })
  }
  return year
}

/** Answers the courses' index and each term's file with a year's */
export const routeYear = async (target: Page | BrowserContext, { index, files }: ShiftedYear) => {
  await target.route(patternOf("courses"), route => route.fulfill({ json: index }))
  await target.route(/\/data\/courses\/shifted-\d+\.json$/, route => {
    const file = files[new URL(route.request().url()).pathname]
    return file ? route.fulfill({ json: file }) : route.fulfill({ status: 404, body: "No such term" })
  })
}

/** A year's term by its place among them, the earliest first */
export const termAt = (year: ShiftedYear, i: number) =>
  year.terms.at(i)!

/** This week's weekday `n`, Monday 0, at a time of day, as an instant: a day classes meet whenever this runs */
export const thisWeek = (now: number, n: number, time: string) =>
  atClock(addDays(localDay(now), n - weekday(localDay(now))), time)

/** The building a registrar's room is in, "Kingsbury N343" as "Kingsbury" */
export const buildingOf = (where: string) =>
  where.split(" ").slice(0, -1).join(" ")

/** A section whose weekly meetings are in two buildings, the first of a term's, and the other building's meeting */
export const twoBuildings = (term: BuildTerm | undefined) => {
  for (const section of term?.sections ?? []) {
    const [first, ...rest] = patternsOf(section)
    const other = rest.find(({ where }) => first && buildingOf(where) && !first.where.includes(buildingOf(where)))
    if (other && buildingOf(first.where))
      return { section, first, other }
  }
}

/** A section that meets weekly in a room the map knows, the first of a term's, which a made-up section is made from */
export const placed = (term: BuildTerm | undefined) =>
  term?.sections.find(section => section.meetings.length > 0 && section.meetings.every(({ days, place }) => days && place))

/** A section made up from another: its own CRN and number, and its meetings as given, each from the other's first */
export const madeFrom = (section: Section, { crn, ...changes }: Partial<Section> & { crn: string }, meetings: Partial<Meeting>[] = [{}]): Section =>
  ({ ...section, crossListed: [], ...changes, crn, meetings: meetings.map(meeting => ({ ...section.meetings[0], ...meeting })) })

/** A course a later term offers and the first doesn't, with its first section there, or none */
export const onlyLater = (year: ShiftedYear | undefined) => {
  if (!year)
    return
  const [first, ...later] = year.terms
  const offered = new Set(first.sections.map(courseOf))
  for (const term of later.toReversed()) {
    const section = term.sections.find(section => !offered.has(courseOf(section)) && !first.sections.some(({ crn }) => crn === section.crn) && section.meetings.some(({ days, place }) => days && place))
    if (section)
      return { term, section, code: courseOf(section), name: codeOf(section) }
  }
}

//#region Rooms to book

const rooms = named<RoomsData>("rooms")
const buildings = new Set((named<{ places: { name: string }[] }>("gazetteer")?.places ?? []).map(({ name }) => name))

/** A building the map knows with rooms 25Live books, the first of the build's by name, and the room listed first on its page */
export const bookable = (() => {
  const spaces = (rooms?.spaces ?? []).filter(({ source, room, place }) => source === "25live" && room && buildings.has(place))
  const [place] = [...new Set(spaces.map(({ place }) => place))].sort()
  const here = spaces.filter(space => space.place === place).sort((a, b) => a.where.localeCompare(b.where, "en", { numeric: true }))
  return here.length ? { place, space: here[0], others: here.slice(1) } : undefined
})()

/** The build's rooms as of now: its spaces, and today as read seven hours ago, with nothing booked */
export const shiftedRooms = (now: number): RoomsData =>
  ({ fetched: now - 7 * HOUR, spaces: rooms?.spaces ?? [], days: [{ day: localDay(now), fetched: now - 7 * HOUR, bookings: [] }] })

/** A booking of a space over an instant: from half an hour before it to an hour after */
export const bookingOver = (space: Pick<Space, "id">, at: number): Booking =>
  ({ space: space.id, start: at - HOUR / 2, end: at + HOUR, type: "Meeting" })

/**
 * Answers the build's rooms with those as of now, and the Worker's word on a day (/api/rooms/<day>, and a room's own)
 * with these bookings, as read just now
 */
export const routeRooms = async (target: Page | BrowserContext, now: number, bookings: Booking[]) => {
  await target.route(patternOf("rooms"), route => route.fulfill({ json: shiftedRooms(now) }))
  await target.route(/\/api\/rooms\/[\d-]+(\/[^/?]+)?$/, route => {
    const [day, space] = new URL(route.request().url()).pathname.split("/").slice(3)
    return route.fulfill({ json: { day, fetched: now, bookings: bookings.filter(booking => localDay(booking.start) === day && (!space || booking.space === decodeURIComponent(space))) } })
  })
}

//#endregion

/** A program's file, by its slug, as the list of programs names it, or none */
export const programFile = (slug: string) => {
  const list = named<PrereqsIndex>("prereqs")?.programs
  return list ? file<Programs>(list).programs.find(program => program.slug === slug)?.file : undefined
}

/** A labelled line of a page's facts, which has no role of its own */
const LINE = ".line"

/** The courses on the map: a section's row wherever it's listed, a page's lines, and My courses in You */
export const courses = (page: Page) => {
  const panel = sheetOf(page)
  return {
    panel,
    heading:  panel.getByRole("heading", { level: 1 }),
    /** A section's row, in search, on a course's page, or among the saved, by its code: "CS 518 (01)" */
    row:      (code: string) => page.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^.*${code.replace(/[()]/g, "\\$&")} · `) }) }),
    /** A line of a page's facts, by its label: "Weekly", "Final", "Instructor" */
    line:     (label: string | RegExp) => panel.locator(LINE).filter({ has: page.getByText(label, { exact: true }) }),
    /** Save, on a section's page, pressed once saved */
    save:     panel.getByRole("button", { name: /^Saved?$/ }),
    /** My courses in You: the sections saved, and adding more */
    saved:    panel.getByRole("list", { name: "Saved sections" }),
    add:      panel.getByLabel("Add courses"),
    /** What adding last said of itself: "Saved 2 sections." */
    status:   panel.getByRole("status"),
    /** The list of programs' search */
    programs: panel.getByLabel("Search programs")
  }
}
