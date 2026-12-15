import { test, expect } from "vitest"
import fc from "fast-check"
import { type Calendar, LETTERS } from "../../src/courses/calendar.mts"
import { type Section, activeTerms, meetingKeys, meetingSpan, occurrences, onDay, rmpUrl, standing, termOf } from "../../src/courses/course.mts"
import { createSchedule, dedupe } from "../../src/courses/rooms.mts"
import { DAY, addDays, atClock, dayStart, localDay, localMinutes, weekday } from "../../src/shared/time.mts"
import { aClock, aDay, calendar, fall, jterm, rawRows, spring } from "./fixtures.mts"
import { aYearAndTerm, daysThrough } from "./generated.mts"

const timed = fall.sections.filter(section => section.meetings.some(meeting => meeting.days))
const aSection = fc.constantFrom(...timed)
/** A section with its meetings in some other order, as the source may list them tomorrow */
const shuffled = (section: Section, order: number[]): Section =>
  ({ ...section, meetings: order.map(i => section.meetings[i]) })
const aPermutation = (n: number) => fc.shuffledSubarray(Array.from({ length: n }, (_, i) => i), { minLength: n, maxLength: n })
const aShuffledSection = aSection.chain(section => fc.tuple(fc.constant(section), aPermutation(section.meetings.length)))

test("the import is whole: every row a section, each CRN once, in-person meetings placed, and the stamps honest", () => {
  expect(fall.sections.length).toBe(rawRows.length)
  expect(new Set(fall.sections.map(section => section.crn)).size).toBe(fall.sections.length)
  const meetings = fall.sections.flatMap(section => section.meetings)
  const inPerson = meetings.filter(meeting => meeting.days && !/^(TBA|On-line course|Off Campus|UNH courses abroad)/.test(meeting.where))
  expect(inPerson.filter(meeting => meeting.place).length / inPerson.length).toBe(1)
  for (const meeting of meetings)
    expect(meeting.where).not.toMatch(/@|\.edu/)
  expect(fall.fetched).toBeLessThan(fall.built)
  expect(fall).toMatchObject({ code: "202610", name: "Fall 2026", from: "2026-08-31", to: "2026-12-22" })
})

/** The weekday a day's classes follow, as the registrar letters them: its own, or the one it's swapped to */
const letterOf = (calendar: Pick<Calendar, "swaps">, day: string, weekday: number) =>
  calendar.swaps[day] ?? LETTERS[weekday]

test("an occurrence falls on a listed weekday, or the weekday the day follows, within the meeting's dates, never on a no-class day, soonest first", () =>
  fc.assert(fc.property(aSection, aDay, (section, day) => {
    const events = occurrences(fall, section, calendar, day)
    const keys = meetingKeys(section)
    for (const event of events) {
      const meeting = section.meetings[keys.indexOf(event.key)]
      expect(meeting.days).toContain(letterOf(calendar, day, weekday(day)))
      expect(meeting.from <= day && day <= meeting.to).toBe(true)
      expect(calendar.noClass).not.toContain(day)
      expect(localDay(event.start)).toBe(day)
      expect(localMinutes(event.start)).toBe(meeting.start)
      expect(localMinutes(event.end)).toBe(meeting.end)
      expect(event.id).toBe(`course:202610:${section.crn}:${day}:${event.key}`)
    }
    for (let i = 1; i < events.length; i++)
      expect(events[i].start).toBeGreaterThanOrEqual(events[i - 1].start)
    const should = section.meetings.filter(meeting => meeting.days.includes(letterOf(calendar, day, weekday(day))) && meeting.from <= day && day <= meeting.to).length
    expect(events.length).toBe(calendar.noClass.includes(day) ? 0 : should)
  }))
)

test("an occurrence's id is keyed by the meeting's content, so it doesn't depend on the order the source lists the section's meetings in", () =>
  fc.assert(fc.property(aShuffledSection, aDay, ([section, order], day) => {
    const ids = occurrences(fall, section, calendar, day).map(event => event.id).sort()
    expect(occurrences(fall, shuffled(section, order), calendar, day).map(event => event.id).sort()).toEqual(ids)
  }))
)

test("a swap day runs the other weekday's classes: 13 October 2026 follows a Wednesday, so Tuesday-only classes don't meet and Wednesday ones do", () => {
  const swapDay = "2026-10-13"
  expect(calendar.swaps).toEqual({ [swapDay]: "W" })
  const tuesdayOnly = timed.filter(section => section.meetings.every(meeting => !meeting.days || meeting.days === "T" || meeting.days === "TR"))
  const wednesday = timed.filter(section => section.meetings.some(meeting => meeting.days === "W" && meeting.from <= swapDay && swapDay <= meeting.to))
  expect(tuesdayOnly.length).toBeGreaterThan(20)
  expect(wednesday.length).toBeGreaterThan(5)
  expect(onDay(fall, calendar, swapDay, tuesdayOnly)).toEqual([])
  expect(onDay(fall, calendar, swapDay, wednesday).length).toBeGreaterThan(0)
  expect(onDay(fall, calendar, addDays(swapDay, -7), tuesdayOnly).length).toBeGreaterThan(0)
})

test("no classes on Thanksgiving, Labor Day or Veterans Day, and classes on every other weekday of the term till its finals", () => {
  for (const day of calendar.noClass)
    expect(onDay(fall, calendar, day)).toEqual([])
  let weekdays = 0
  for (let day = fall.from; day <= calendar.terms[fall.code].end!; day = addDays(day, 1))
    if (weekday(day) < 5 && !calendar.noClass.includes(day)) {
      weekdays++
      expect(onDay(fall, calendar, day).length).toBeGreaterThan(50)
    }
  expect(weekdays).toBeGreaterThan(65)
})

const schedule = createSchedule([fall], calendar)

test("what's scheduled at a place now is the brute-force answer with each physical class once", () => {
  const places = [...new Set(fall.sections.flatMap(section => section.meetings.flatMap(meeting => meeting.place ?? [])))]
  fc.assert(fc.property(fc.constantFrom(...places), aDay, aClock, (place, day, time) => {
    const now = atClock(day, time)
    const slow = onDay(fall, calendar, day).filter(event => event.place === place && event.start <= now && now < event.end).map(event => event.id).sort()
    const fast = schedule.now({ place }, now)
    expect(fast.flatMap(({ event, also }) => [event.id, ...also.map(section => event.id.replace(event.crn, section.crn))]).sort()).toEqual(slow)
    // Each joined is cross-listed with, or of the course of, one joined before it
    const isOne = (a: Section, b: Section) => a.crossListed.includes(b.crn) || b.crossListed.includes(a.crn) || `${a.subject} ${a.number}` === `${b.subject} ${b.number}`
    for (const { section, also } of fast)
      for (const [i, twin] of also.entries())
        expect([section, ...also.slice(0, i)].some(joined => isOne(joined, twin))).toBe(true)
    // A room's own answer is the building's, narrowed to it
    for (const { meeting } of fast)
      expect(schedule.now({ room: meeting.where.toLowerCase() }, now).map(({ event }) => event.id))
        .toEqual(fast.filter(other => other.meeting.where === meeting.where).map(({ event }) => event.id))
  }), { numRuns: 60 })
  expect(schedule.now({ place: "Kingsbury Hall" }, atClock("2026-10-14", "12:00")).length).toBeGreaterThan(0)
})

test("a place's day is every class there that day once, soonest first, and its rooms are those ever scheduled there", () =>
  fc.assert(fc.property(aDay, day => {
    const list = schedule.on({ place: "Kingsbury Hall" }, day)
    for (let i = 1; i < list.length; i++)
      expect(list[i].event.start).toBeGreaterThanOrEqual(list[i - 1].event.start)
    const all = onDay(fall, calendar, day).filter(event => event.place === "Kingsbury Hall")
    expect(list.length + list.reduce((n, { also }) => n + also.length, 0)).toBe(all.length)
    for (const { meeting } of list)
      expect(schedule.roomsIn("Kingsbury Hall")).toContain(meeting.where)
  }), { numRuns: 30 })
)

test("cross-listed sections meeting together are one class: a kept class and each section folded into it share a room, a time and a cross-listing, and no two kept classes do", () => {
  const listed = fall.sections.filter(section => section.crossListed.length && section.meetings.some(meeting => meeting.days && meeting.place))
  expect(listed.length).toBeGreaterThan(20)
  const sample = listed.map(section => ({ section, meeting: section.meetings[0], also: [] as Section[] }))
  const kept = dedupe(sample)
  // Cross-listed, or two sections of one course, which in one room at one time are one class
  const linked = (a: Section, b: Section) => a.crossListed.includes(b.crn) || b.crossListed.includes(a.crn) || `${a.subject} ${a.number}` === `${b.subject} ${b.number}`
  const same = (a: typeof sample[number], b: typeof sample[number]) => a.meeting.where === b.meeting.where && a.meeting.start === b.meeting.start && a.meeting.end === b.meeting.end
  expect(kept.length).toBeLessThan(sample.length)
  expect(kept.reduce((n, { also }) => n + also.length, 0)).toBe(sample.length - kept.length)
  for (const keeper of kept)
    for (const twin of keeper.also)
      expect(linked(keeper.section, twin) && same(keeper, sample.find(s => s.section === twin)!)).toBe(true)
  for (const a of kept)
    for (const b of kept)
      if (a !== b)
        expect(linked(a.section, b.section) && same(a, b)).toBe(false)
})

test("a section's standing is the meeting under way and the next to start, whichever order the source lists its meetings in", () =>
  fc.assert(fc.property(aShuffledSection, aDay, aClock, ([section, order], day, time) => {
    const now = atClock(day, time)
    // However far off, through its last meeting
    const all = daysThrough(day, meetingSpan(section).to).flatMap(on => occurrences(fall, section, calendar, on)).sort((a, b) => a.start - b.start)
    const { current, next } = standing(fall, section, calendar, now)
    expect(current?.id).toBe(all.find(event => event.start <= now && now < event.end)?.id)
    expect(next?.id).toBe(all.find(event => event.start > now)?.id)
    if (next)
      expect(next.start).toBeGreaterThan(now)
    const again = standing(fall, shuffled(section, order), calendar, now)
    expect(again.current?.id).toBe(current?.id)
    expect(again.next?.id).toBe(next?.id)
  }))
)

test("CEE 400 (05) lists its Monday 2:10 meeting before its 12:10 lecture, and the next start on a Monday morning is still 12:10", () => {
  const section = fall.sections.find(section => section.crn === "15646")!
  expect(section.meetings.map(meeting => meeting.start)).toEqual([850, 730])
  const { current, next } = standing(fall, section, calendar, atClock("2026-10-26", "09:00"))
  expect(current).toBeUndefined()
  expect(localMinutes(next!.start)).toBe(730)
  expect(next!.where).toBe("Kingsbury N334")
  // At 1 PM the lecture is over and the 2:10 is next; at 2:30 it's under way and Wednesday's lecture is next
  expect(localMinutes(standing(fall, section, calendar, atClock("2026-10-26", "13:00")).next!.start)).toBe(850)
  const during = standing(fall, section, calendar, atClock("2026-10-26", "14:30"))
  expect(during.current?.where).toBe("Kingsbury N121")
  expect(localDay(during.next!.start)).toBe("2026-10-28")
})

test("CS 518 (01) meets in N343 on Tuesday and Thursday and in N113 on Friday, and each day's occurrence says its own room", () => {
  const section = fall.sections.find(section => section.crn === "12496")!
  expect(occurrences(fall, section, calendar, "2026-10-27")[0].where).toBe("Kingsbury N343")
  expect(occurrences(fall, section, calendar, "2026-10-30")[0].where).toBe("Kingsbury N113")
  expect(new Set(section.meetings.map(meeting => meeting.where)).size).toBe(2)
})

test("the live terms at an instant are those not over that have begun or whose registration has opened: fall alone in October, J-Term from its registration, spring from its, and fall through its finals beside them", () => {
  const terms = [fall, jterm, spring]
  const live = (day: string) => activeTerms(terms, atClock(day, "12:00"), calendar).map(term => term.code)
  // The calendar's first "registration begins" of each, whoever it's for
  expect(calendar.terms[jterm.code].opens).toBe("2026-10-26")
  expect(calendar.terms[spring.code].opens).toBe("2026-11-16")
  expect(live("2026-10-25")).toEqual(["202610"])
  expect(live("2026-10-26")).toEqual(["202610", "202630"])
  expect(live("2026-11-16")).toEqual(["202610", "202630", "202650"])
  // A term runs through its finals, a week past its last class, so its sections and finals are there in finals week
  expect(fall.to).toBe(calendar.terms[fall.code].finals![1])
  expect(fall.to > calendar.terms[fall.code].end!).toBe(true)
  expect(live(fall.to)).toEqual(["202610", "202630", "202650"])
  expect(live(addDays(fall.to, 1))).toEqual(["202630", "202650"])
  expect(live("2027-03-01")).toEqual(["202650"])
  // Where the calendar doesn't say when its registration opens, a term listed is live till it's over
  expect(activeTerms(terms, atClock("2026-09-01", "12:00")).map(term => term.code)).toEqual(["202610", "202630", "202650"])
  // A term is live from its registration's opening, or its first day if that's sooner, through its last day, never outside
  fc.assert(fc.property(fc.integer({ min: -200, max: 200 }), fc.integer({ min: -30, max: 150 }), (offset, lead) => {
    const day = addDays(fall.from, offset)
    const opened = { terms: { [fall.code]: { ...calendar.terms[fall.code], opens: addDays(fall.from, -lead) } } }
    expect(activeTerms([fall], atClock(day, "12:00"), opened).length).toBe(offset >= Math.min(0, -lead) && day <= fall.to ? 1 : 0)
  }))
})

test("a term joins its index entry and its file only when they agree", () => {
  const { sections, built, ...entry } = fall
  const joined = termOf({ built }, { ...entry, sections: sections.length, file: "/data/courses/x.json" }, { code: "202610", sections })
  expect(joined).toEqual(fall)
  expect(() => termOf({ built }, { ...entry, sections: sections.length, file: "/data/courses/x.json" }, { code: "202650", sections })).toThrow(/isn't the term/)
  expect(() => termOf({ built }, { ...entry, sections: 1, file: "/data/courses/x.json" }, { code: "202610", sections })).toThrow(/isn't the term/)
})

test("R is Thursday, as the registrar writes the weekdays", () => {
  const section: Section = { ...timed[0], meetings: [{ days: "R", start: 600, end: 660, from: fall.from, to: fall.to, where: "x" }] }
  const thursday = "2026-10-15"
  expect(weekday(thursday)).toBe(3)
  expect(occurrences(fall, section, calendar, thursday)).toHaveLength(1)
  expect(occurrences(fall, section, calendar, addDays(thursday, 1))).toHaveLength(0)
})

test("an instructor's RateMyProfessors link searches UNH's school for their name", () => {
  expect(rmpUrl("David Benedetto")).toBe("https://www.ratemyprofessors.com/search/professors/1231?q=David+Benedetto")
  expect(rmpUrl("Zoë O'Brien-Núñez & Co")).toBe("https://www.ratemyprofessors.com/search/professors/1231?q=Zo%C3%AB+O%27Brien-N%C3%BA%C3%B1ez+%26+Co")
})

test("any name round-trips through its RateMyProfessors link, which never leaves the school's search", () =>
  fc.assert(fc.property(fc.string({ unit: "grapheme" }), name => {
    const url = new URL(rmpUrl(name))
    expect(url.origin + url.pathname).toBe("https://www.ratemyprofessors.com/search/professors/1231")
    expect([...url.searchParams.keys()]).toEqual(["q"])
    expect(url.searchParams.get("q")).toBe(name)
  }))
)

/** A section's every dated meeting from a day through a term's last, soonest first, found a day at a time */
const meetingsFrom = (term: Parameters<typeof occurrences>[0] & { to: string }, section: Section, calendar: Calendar, from: string) =>
  daysThrough(from, term.to).flatMap(day => occurrences(term, section, calendar, day))

/** A made year, one of its terms but the first, one of that term's sections, and how far through some span an instant is */
const aSectionToCome = aYearAndTerm(1).chain(([year, i]) =>
  fc.tuple(fc.constant(year), fc.constant(year.terms[i]), fc.constantFrom(...year.terms[i].sections), fc.double({ min: 0, max: 0.999, noNaN: true })))

test("[CRS-03] a section of a term that hasn't begun has a next meeting, its first, however far off the term is", () =>
  fc.assert(fc.property(aSectionToCome, ([{ calendar }, term, section, through]) => {
    // Any instant from when the term's registration opens to its first day
    const now = dayStart(term.opens) + Math.floor((dayStart(term.start) - dayStart(term.opens)) * through)
    const [first] = meetingsFrom(term, section, calendar, term.start)
    expect(first.start).toBeGreaterThan(now)
    const { current, next } = standing(term, section, calendar, now)
    expect(current).toBeUndefined()
    expect(next?.id).toBe(first.id)
  }))
)

test("a section of a term that begins within three weeks has a next meeting, its first", () =>
  fc.assert(fc.property(aSectionToCome, ([{ calendar }, term, section, through]) => {
    const [first] = meetingsFrom(term, section, calendar, term.start)
    // Within the three weeks before its first meeting, less a day for the hour a clock change takes
    const now = first.start - 1 - Math.floor(19 * DAY * through)
    expect(standing(term, section, calendar, now).next?.id).toBe(first.id)
  }))
)

test("[G-06] a recess is skipped: during it a section's next meeting is its first after it, never on a day without classes", () =>
  fc.assert(fc.property(aSectionToCome, fc.integer({ min: 0, max: 4 }), aClock, ([{ calendar }, term, section], into, time) => {
    const now = atClock(term.recess[into], time)
    const { current, next } = standing(term, section, calendar, now)
    expect(current).toBeUndefined()
    // None where every class left after it falls on a day without any
    expect(next?.id).toBe(meetingsFrom(term, section, calendar, term.recess[into]).find(event => event.start > now)?.id)
    if (next) {
      expect(localDay(next.start) > term.recess[4]).toBe(true)
      expect(calendar.noClass).not.toContain(localDay(next.start))
    }
  }))
)

test("no class meets on a UNH holiday, nor on any day the calendar says has no classes, in any term", () => {
  for (const term of [fall, jterm, spring])
    for (const day of new Set([...calendar.holidays, ...calendar.noClass]))
      expect(onDay(term, calendar, day)).toEqual([])
  fc.assert(fc.property(aSectionToCome, ([{ calendar }, term, section]) => {
    for (const day of calendar.noClass)
      expect(occurrences(term, section, calendar, day)).toEqual([])
  }))
})
