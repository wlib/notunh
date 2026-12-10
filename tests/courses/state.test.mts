// The courses' state on the map (src/map/state/courses.mts), loaded afresh in a fake page at a generated moment of a
// generated year (generated.mts), its index listing every term of the year and each term's file fetched as asked:
// the terms search and Add courses read, and the sections saved among them. A term whose registration is open is
// there to be found, and a section saved is listed while its term isn't over, however far off the term's first day

import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { r } from "bruh/reactive"
import { codeOf, courseOf } from "../../src/courses/course.mts"
import { crnsIn } from "../../src/courses/search.mts"
import { keyOf } from "../../src/courses/saved.mts"
import { NO_PREREQS } from "../../src/programs/prereqs.mts"
import { DAY, dayStart } from "../../src/shared/time.mts"
import { fakePage, leavePage } from "../shell/page.mts"
import { type MadeTerm, type Year, aYearAndTerm, indexOf } from "./generated.mts"

// Each run loads the map's courses afresh, which is slower than the pure properties
fc.configureGlobal({ numRuns: 25 })

afterEach(leavePage)

/** The courses' state at an instant of a year, the courses asked for and loaded, with the terms it read */
const coursesAt = async (year: Year, at: number) => {
  const { index, files } = indexOf(year, at)
  const page = fakePage({ at })
  vi.stubGlobal("location", { reload: page.reload, pathname: "/map/", search: "" })
  vi.stubGlobal("navigator", { locks: page.locks, onLine: true })
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url, "http://notunh.test").pathname
    return path in files ? Response.json(files[path]) : new Response("", { status: 404 })
  })
  const { createCoursesState } = await import("../../src/map/state/courses.mts")
  const state = createCoursesState({ coursesIndex: r(index), prereqsIndex: r(NO_PREREQS), now: r(at / 1000) })
  state.wantCourses()
  const loaded = async () => {
    void state.courses.value
    for (let turn = 0; turn < 20 && !state.courses.peek(); turn++)
      await vi.advanceTimersByTimeAsync(0)
    return state.courses.peek()!
  }
  return { state, loaded }
}

/** A year, one of its terms but the first, and how far through some span an instant is */
const aTermToCome = fc.tuple(aYearAndTerm(1), fc.double({ min: 0, max: 0.999, noNaN: true }))

/** An instant some way from one day's start to another's */
const between = (from: string, to: string, through: number) =>
  dayStart(from) + Math.floor((dayStart(to) - dayStart(from)) * through)

/** The term before a term, which is running or just over while the next one's registration is open */
const before = (year: Year, term: MadeTerm) =>
  year.terms[year.terms.indexOf(term) - 1]

test("a term that's running or begins within two weeks is read, and its sections are found by code and by CRN", async () => {
  await fc.assert(fc.asyncProperty(aTermToCome, async ([[year, i], through]) => {
    const term = year.terms[i]
    const { loaded } = await coursesAt(year, between(term.start, term.to, through) - 13 * DAY * (through < 0.5 ? 1 : 0))
    const courses = await loaded()
    expect(courses.terms.map(({ code }) => code)).toContain(term.code)
    const [section] = term.sections
    expect(courses.search(courseOf(section), Infinity).sections.map(found => codeOf(found.section))).toContain(codeOf(section))
    expect(crnsIn(section.crn, courses.terms).map(found => found.term.code)).toContain(term.code)
  }))
})

test("[CRS-01] a term whose registration is open is read, however far off its first class, and its sections are found by code and by CRN", async () => {
  await fc.assert(fc.asyncProperty(aTermToCome, async ([[year, i], through]) => {
    const term = year.terms[i]
    const { loaded } = await coursesAt(year, between(term.opens, term.start, through))
    const courses = await loaded()
    expect(courses.terms.map(({ code }) => code)).toContain(term.code)
    const [section] = term.sections
    expect(courses.search(courseOf(section), Infinity).sections.map(found => `${found.term.code} ${codeOf(found.section)}`)).toContain(`${term.code} ${codeOf(section)}`)
    expect(crnsIn(section.crn, courses.terms).map(found => found.term.code)).toContain(term.code)
  }))
})

test("[CRS-02] a section saved is listed while its term isn't over, a term yet to begin among them, whenever it's asked", async () => {
  await fc.assert(fc.asyncProperty(aTermToCome, async ([[year, i], through]) => {
    const term = year.terms[i]
    const [section] = term.sections
    // Any instant from the term before's first day to this term's last
    const { state, loaded } = await coursesAt(year, between(before(year, term).from, term.to, through))
    await loaded()
    state.save({ term, section })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.savedKeys.value).toEqual([keyOf(term.code, section.crn)])
    for (let turn = 0; turn < 20 && !state.saved.value.length; turn++)
      await vi.advanceTimersByTimeAsync(0)
    expect(state.saved.value.map(found => keyOf(found.term.code, found.section.crn))).toEqual([keyOf(term.code, section.crn)])
  }))
})

test("a section saved in a term that's running is listed, and one of a term that's over isn't", async () => {
  await fc.assert(fc.asyncProperty(aTermToCome, async ([[year, i], through]) => {
    const [term, last] = [year.terms[i], before(year, year.terms[i])]
    const { state, loaded } = await coursesAt(year, between(term.start, term.to, through))
    await loaded()
    state.save({ term, section: term.sections[0] })
    state.save({ term: last, section: last.sections[0] })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.savedKeys.value).toHaveLength(2)
    expect(state.saved.value.map(found => found.term.code)).toEqual([term.code])
  }))
})
