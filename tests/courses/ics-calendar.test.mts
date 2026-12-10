// A section's calendar file (src/courses/ics.mts, src/shared/ics.mts) against the academic calendar itself, for every
// section of the fixtures' three terms: what a calendar app makes of the file's rules is the days worked out here
// straight from the calendar's days without classes, its swapped days, and each meeting's own dates, with no rule of
// the app's between; nothing meets on a holiday or a break, a swapped day runs the weekday it's swapped to and not
// its own, and nothing meets past its last day; and the file is as RFC 5545 has it. A one-day row of finals week is
// an exam, which the file should say

import { test, expect } from "vitest"
import fc from "fast-check"
import { LETTERS } from "../../src/courses/calendar.mts"
import { type Meeting, type Section, type Term, KINDS, courseOf, meetingKeys, meets } from "../../src/courses/course.mts"
import { icsOf } from "../../src/courses/ics.mts"
import { LINE } from "../../src/shared/ics.mts"
import { type Day, addDays, atClock, weekday } from "../../src/shared/time.mts"
import { calendar, fall, jterm, spring } from "./fixtures.mts"

const BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]

/** The VEVENTs of a file, each as its properties, lines unfolded */
const vevents = (ics: string) =>
  ics.replace(/\r\n /g, "").split("\r\n").reduce<Record<string, string[]>[]>((events, line) => {
    const [, name, value] = line.match(/^([A-Z-]+)(?:;[^:]*)?:(.*)$/) ?? []
    if (name === "BEGIN" && value === "VEVENT")
      events.push({})
    else if (name && events.length && !("END" in events.at(-1)!))
      (events.at(-1)![name] ??= []).push(value)
    return events
  }, [])

const dayOf = (stamp: string): Day =>
  `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`

/** A VEVENT's days as a calendar app computes them: its own where it doesn't repeat, else its weekly rule's to its UNTIL, the UTC instant it is, less its EXDATEs */
const expand = (event: Record<string, string[]>) => {
  const start = event.DTSTART[0]
  if (!event.RRULE)
    return [dayOf(start)]
  const until = Date.parse(event.RRULE[0].match(/UNTIL=(\d{8}T\d{6}Z)/)![1].replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, "$1-$2-$3T$4:$5:$6Z"))
  const days = event.RRULE[0].match(/BYDAY=([A-Z,]+)/)![1].split(",").map(code => BYDAY.indexOf(code))
  const time = `${start.slice(9, 11)}:${start.slice(11, 13)}`
  const out = new Set<Day>()
  for (let day = dayOf(start); atClock(day, time) <= until; day = addDays(day, 1))
    if (days.includes(weekday(day)))
      out.add(day)
  for (const excepted of event.EXDATE ?? [])
    out.delete(dayOf(excepted))
  return [...out]
}

/** The days a file says a meeting is on, by the meeting's key among its section's, every VEVENT of it together */
const toldOf = (term: Term, section: Section) => {
  const told = new Map<string, Day[]>()
  for (const event of vevents(icsOf([{ term, section }], calendar))) {
    const [, key] = event.UID[0].match(new RegExp(`^(?:\\d{4}-\\d\\d-\\d\\d-)?course-${term.code}-${section.crn}-(.+)@notunh\\.app$`))!
    told.set(key, [...told.get(key) ?? [], ...expand(event)].sort())
  }
  return told
}

/** The weekday a day runs as: the one it's swapped to, else its own, as the registrar letters them */
const runsAs = (day: Day) =>
  calendar.swaps[day] ?? LETTERS[weekday(day)]

/** The days a meeting is on by the academic calendar alone: each of its own dates that classes meet on and that runs as one of its weekdays */
const meetsOn = (meeting: Meeting) => {
  const days: Day[] = []
  for (let day = meeting.from; day <= meeting.to; day = addDays(day, 1))
    if (!calendar.noClass.includes(day) && meeting.days.includes(runsAs(day)))
      days.push(day)
  return days
}

const timed = [fall, jterm, spring].flatMap(term => term.sections.filter(meets).map(section => ({ term, section })))
/** A section by its place among them, so a failure names a number, not a term's every section */
const aSection = fc.nat({ max: timed.length - 1 })

test("[G-66] a calendar app's days for every meeting of every section are the academic calendar's: its weekdays between its own dates, less the days without classes, a swapped day as the weekday it runs", () => {
  expect(timed.length).toBeGreaterThan(100)
  for (const { term, section } of timed) {
    const told = toldOf(term, section)
    const keys = meetingKeys(section)
    section.meetings.forEach((meeting, i) => {
      if (meeting.days)
        expect(told.get(keys[i]) ?? [], `${courseOf(section)} (${section.section}) ${meeting.days}`).toEqual(meetsOn(meeting))
    })
    expect(told.size).toBe(section.meetings.filter(meeting => meeting.days && meetsOn(meeting).length).length)
  }
})

test("no section's file has it meet on a holiday or any other day without classes, whichever sections are saved together", () =>
  fc.assert(fc.property(fc.uniqueArray(aSection, { minLength: 1, maxLength: 5 }), picked => {
    const saved = picked.map(i => timed[i])
    const days = vevents(icsOf(saved, calendar)).flatMap(expand)
    expect(days.length).toBeGreaterThan(0)
    expect(days.filter(day => calendar.noClass.includes(day) || calendar.holidays.includes(day))).toEqual([])
  }), { numRuns: 60 }))

test("on a swapped day, the classes of the weekday it runs as meet, and those of its own weekday alone don't", () => {
  const swaps = Object.entries(calendar.swaps)
  expect(swaps.length).toBeGreaterThan(0)
  for (const [day, letter] of swaps) {
    const own = LETTERS[weekday(day)]
    const over = timed.flatMap(({ term, section }) => section.meetings.flatMap((meeting, i) => meeting.days && meeting.from <= day && day <= meeting.to ? [{ term, section, meeting, key: meetingKeys(section)[i] }] : []))
    const [running, resting] = [over.filter(({ meeting }) => meeting.days.includes(letter)), over.filter(({ meeting }) => meeting.days.includes(own) && !meeting.days.includes(letter))]
    expect(running.length * resting.length).toBeGreaterThan(0)
    for (const { term, section, key } of running)
      expect(toldOf(term, section).get(key)).toContain(day)
    for (const { term, section, key } of resting)
      expect(toldOf(term, section).get(key) ?? []).not.toContain(day)
  }
})

test("no meeting is told past its own last day, which for most is the term's last day of classes, and one that runs to it meets on its last such weekday", () =>
  fc.assert(fc.property(aSection, i => {
    const { term, section } = timed[i]
    const told = toldOf(term, section)
    const end = calendar.terms[term.code]?.end
    section.meetings.forEach((meeting, i) => {
      const days = told.get(meetingKeys(section)[i]) ?? []
      expect(days.filter(day => day > meeting.to || day < meeting.from)).toEqual([])
      if (!meeting.days || meeting.to !== end)
        return
      // The last day of classes, or the nearest day before it that runs as one of its weekdays with classes on
      let last = end
      while (last >= meeting.from && (calendar.noClass.includes(last) || !meeting.days.includes(runsAs(last))))
        last = addDays(last, -1)
      expect(days.at(-1)).toBe(last >= meeting.from ? last : undefined)
    })
  }), { numRuns: 200 }))

test("a section's file is lines ended by CRLF, none over 75 octets, with a room's commas escaped", () => {
  const octets = (text: string) => new TextEncoder().encode(text).length
  fc.assert(fc.property(aSection, fc.constantFrom("Kingsbury N343", "Paul College, Room G59", "Cole (Barton Annex), C219; east door"), (i, where) => {
    const { term, section } = timed[i]
    const ics = icsOf([{ term, section: { ...section, meetings: section.meetings.map(meeting => ({ ...meeting, where })) } }], calendar)
    expect(ics.endsWith("\r\n")).toBe(true)
    expect(ics.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/)
    for (const line of ics.split("\r\n"))
      expect(octets(line)).toBeLessThanOrEqual(LINE)
    for (const event of vevents(ics))
      expect(event.LOCATION).toEqual([where.replace(/([,;])/g, "\\$1")])
  }), { numRuns: 60 })
})

/** Sections with a weekly lecture, each given a one-day row in its term's finals, as the registrar lists an exam's slot */
const examined = [fall, spring].flatMap(term => {
  const finals = calendar.terms[term.code]?.finals
  return finals ? term.sections.filter(section => section.kind === "LEC" && section.meetings.some(meeting => meeting.days && meeting.place)).map(section => ({ term, section, finals })) : []
})

test("[CAL-02] a one-day row in finals week is named as an exam in the section's file, and its weekly meetings as the lectures they are", () =>
  fc.assert(fc.property(fc.nat({ max: examined.length - 1 }), fc.nat(7), (i, nth) => {
    const { term, section, finals: [first, last] } = examined[i]
    let day = first
    for (let i = 0; i < nth && day < last; i++)
      day = addDays(day, 1)
    fc.pre(weekday(day) < 5)
    const weekly = section.meetings.find(meeting => meeting.days && meeting.place)!
    const exam: Meeting = { ...weekly, days: LETTERS[weekday(day)], from: day, to: day, start: 8 * 60, end: 10 * 60 }
    const events = vevents(icsOf([{ term, section: { ...section, meetings: [...section.meetings, exam] } }], calendar))
    const lecture = `${courseOf(section)} ${KINDS[section.kind]}`
    const stamp = `${day.replaceAll("-", "")}T080000`
    const slots = events.filter(event => event.DTSTART[0] === stamp)
    const others = events.filter(event => event.DTSTART[0] !== stamp)
    // The exam's slot is told once, on its day, and every weekly meeting is the lecture
    expect(slots).toHaveLength(1)
    expect(slots.flatMap(expand)).toEqual([day])
    expect(others.length).toBeGreaterThan(0)
    for (const event of others)
      expect(event.SUMMARY).toEqual([lecture])
    expect(slots[0].SUMMARY[0]).not.toBe(lecture)
    expect(slots[0].SUMMARY[0]).toMatch(/exam|final/i)
  }), { numRuns: 60 }))
