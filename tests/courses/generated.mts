// Academic years made up for the courses' properties, so a rule about terms holds for any calendar and not for
// 2026's alone: a few terms one after another, each with its classes' dates, a reading day, a finals window, the day
// its registration opens, a recess and a few days without classes, and its sections, each meeting weekly in a room
// or two and some sitting a one-day exam in finals week. As the index lists them (CoursesIndex) and as loaded (Term)

import fc from "fast-check"
import { type Calendar, type KeyDate, LETTERS, emptyCalendar, termName } from "../../src/courses/calendar.mts"
import type { CoursesIndex, Meeting, Section, Term, TermFile } from "../../src/courses/course.mts"
import { type Day, addDays, weekday } from "../../src/shared/time.mts"

/** A term made up: its dates as the calendar has them, when its registration opens, and its sections */
export type MadeTerm = Term & { start: Day, end: Day, reading: Day, finals: [Day, Day], opens: Day, recess: Day[] }

/** A year made up: its calendar and its terms, the earliest first */
export type Year = { calendar: Calendar, terms: MadeTerm[] }

const BUILDINGS = ["Kingsbury", "Horton", "Parsons", "Murkland", "Morse"]

/** Term codes in the order terms come, from a fall: UNH codes by academic year (termCode in src/courses/calendar.mts) */
const codeAt = (year: number, i: number) =>
  `${year + Math.floor(i / 4)}${["10", "30", "50", "70"][i % 4]}`

const aWeekly = fc.record({
  days:     fc.subarray([...LETTERS.slice(0, 5)], { minLength: 1, maxLength: 3 }).map(letters => letters.join("")),
  start:    fc.integer({ min: 96, max: 216 }).map(slot => slot * 5),
  length:   fc.constantFrom(50, 80, 110, 170),
  building: fc.constantFrom(...BUILDINGS),
  room:     fc.integer({ min: 100, max: 399 })
})

const aSectionShape = fc.record({
  weekly:  fc.uniqueArray(aWeekly, { minLength: 1, maxLength: 3, selector: ({ days, start }) => `${days} ${start}` }),
  /** Whether it sits an exam in finals week, which the registrar lists as a meeting of one day, and how far into the window */
  exam:    fc.option(fc.record({ into: fc.nat(), start: fc.constantFrom(480, 630, 780, 930) }), { nil: undefined }),
  subject: fc.constantFrom("CS", "MATH", "PSYC", "ENGL", "ACC"),
  number:  fc.integer({ min: 400, max: 899 })
})

const aTermShape = fc.record({
  /** Days from the term before's last, or from the year's first day */
  gap:      fc.integer({ min: 2, max: 45 }),
  weeks:    fc.integer({ min: 6, max: 15 }),
  /** Days before its first class that its registration opens */
  lead:     fc.integer({ min: 15, max: 120 }),
  finals:   fc.integer({ min: 2, max: 6 }),
  /** The week of the term its recess is, and single days without classes, by how far into the term */
  recess:   fc.integer({ min: 2, max: 4 }),
  off:      fc.uniqueArray(fc.integer({ min: 0, max: 34 }), { maxLength: 3 }),
  sections: fc.array(aSectionShape, { minLength: 1, maxLength: 4 })
})

/** The Monday on or after a day */
const mondayFrom = (day: Day) =>
  addDays(day, (7 - weekday(day)) % 7)

const made = (first: Day, year: number, shapes: (typeof aTermShape extends fc.Arbitrary<infer T> ? T : never)[]): Year => {
  const calendar = emptyCalendar()
  const terms: MadeTerm[] = []
  let after = first
  shapes.forEach((shape, i) => {
    const code = codeAt(year, i)
    const name = termName(code)
    // Classes from a Monday through a Friday, a reading day after the weekend, then finals
    const start = mondayFrom(addDays(after, shape.gap))
    const end = addDays(start, shape.weeks * 7 - 3)
    const reading = addDays(end, 3)
    const finals: [Day, Day] = [addDays(reading, 1), addDays(reading, shape.finals)]
    const opens = addDays(start, -shape.lead)
    const recess = Array.from({ length: 5 }, (_, day) => addDays(start, shape.recess * 7 + day))
    const off = shape.off.map(into => addDays(start, 7 + into)).filter(day => day <= end)
    const sections = shape.sections.map(({ weekly, exam, subject, number }, n): Section => {
      const sitting = exam && addDays(finals[0], exam.into % shape.finals)
      const meetings: Meeting[] = [
        ...weekly.map(({ days, start: at, length, building, room }): Meeting => ({ days, start: at, end: at + length, from: start, to: end, place: `${building} Hall`, where: `${building} ${room}` })),
        ...sitting ? [{ days: LETTERS[weekday(sitting)], start: exam.start, end: exam.start + 120, from: sitting, to: sitting, place: `${weekly[0].building} Hall`, where: `${weekly[0].building} ${weekly[0].room}` }] : []
      ]
      return { crn: String(10000 + i * 1000 + n), subject, number: String(number), section: String(n + 1).padStart(2, "0"), title: `${subject} ${number} of ${name}`, kind: "LEC", mode: "IPFF", credits: "4.0", from: start, to: end, instructors: [], meetings, crossListed: [] }
    })
    calendar.terms[code] = { name, start, end, finals, reading: [reading], opens }
    calendar.noClass.push(...recess, ...off)
    const dates: KeyDate[] = [
      { day: opens, kind: "registration", title: "Seniors · registration opens", audience: "senior", detail: `${name} · 8:30am` },
      { day: start, kind: "term", title: `${name} Classes Begin` },
      { day: end, kind: "term", title: `${name} Last Day of Classes` }
    ]
    calendar.dates.push(...dates)
    terms.push({ code, name, from: start, to: finals[1], fetched: 0, built: 1, sections, start, end, reading, finals, opens, recess })
    after = finals[1]
  })
  calendar.noClass = [...new Set(calendar.noClass)].sort()
  calendar.dates.sort((a, b) => a.day.localeCompare(b.day))
  return { calendar, terms }
}

/** A year of two to four terms, from a fall whose first classes are some day of some year */
export const aYear: fc.Arbitrary<Year> = fc.tuple(fc.integer({ min: 2024, max: 2034 }), fc.integer({ min: 0, max: 60 }), fc.array(aTermShape, { minLength: 2, maxLength: 4 }))
  .map(([year, into, shapes]) => made(addDays(`${year}-08-01`, into), year, shapes))

/** A year and one of its terms, by its place among them */
export const aYearAndTerm = (from = 0) =>
  aYear.chain(year => fc.tuple(fc.constant(year), fc.integer({ min: Math.min(from, year.terms.length - 1), max: year.terms.length - 1 })))

/** Where a made term's file is served */
export const fileOf = (code: string) =>
  `/data/courses/made-${code}.json`

/** A year as the courses' index lists it, built at an instant, and each term's file by its path */
export const indexOf = ({ calendar, terms }: Year, built: number): { index: CoursesIndex, files: Record<string, TermFile> } => ({
  index: {
    built,
    calendar,
    terms: terms.map(({ code, name, from, to, sections }) => ({ code, name, from, to, fetched: built, sections: sections.length, file: fileOf(code) })),
    files: terms.map(({ code }) => fileOf(code))
  },
  files: Object.fromEntries(terms.map(({ code, sections }) => [fileOf(code), { code, sections }]))
})

/** Every day from one through another */
export const daysThrough = (from: Day, to: Day) => {
  const days: Day[] = []
  for (let day = from; day <= to; day = addDays(day, 1))
    days.push(day)
  return days
}
