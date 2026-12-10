// The terms on a page: the index its head names (courses.json, through latest in src/shell/build.mts), and each live
// term's file, loaded only once something asks for courses, so the sections never hold up a page's first load; and
// the terms still to come, their registration not yet open, loaded only once a course's page or a section saved in
// one asks for them. The files are named by their content, so
// immutable (src/shell/observed.mts), and a newer index's are loaded and swapped in as they come, each set as a
// resource (bruh/time). What's derived from the live terms, people, search and the rooms' schedule, is made once per
// set of terms

import { type Read, r } from "bruh/reactive"
import { resource } from "bruh/time"
import { type CoursesIndex, type Term, type TermEntry, TermFile, activeTerms, termOf } from "../course.mts"
import { createPeople } from "../people.mts"
import { createCourseSearch } from "../search.mts"
import { createSchedule } from "../rooms.mts"
import { loadTemporal } from "../../shared/temporal.mts"
import { dayStart, localDay } from "../../shared/time.mts"
import { LOADING, jsonOf, loadFile } from "../../shell/observed.mts"
import { today } from "../../shell/lifecycle.mts"
import { isSameList } from "../../shell/state.mts"

const TERM = jsonOf(TermFile)

/**
 * The terms of an index that are yet to start and aren't live yet, their registration still to open, as a course's
 * page shows the next term's sections and a section saved in one is listed
 */
export const laterTerms = (index: CoursesIndex, now: number) => {
  const live = activeTerms(index.terms, now, index.calendar)
  return index.terms.filter(entry => !live.includes(entry) && entry.from > localDay(now))
}

/** The live terms and everything made of them */
const derive = (index: CoursesIndex, terms: Term[]) => {
  const people = createPeople(terms)
  return { calendar: index.calendar, terms, people, search: createCourseSearch(terms, people), schedule: createSchedule(terms, index.calendar) }
}
export type Courses = ReturnType<typeof derive>

/**
 * Some terms of whichever index is newest, as `termsOf` picks them for a day, loaded once `isWanted` first holds and
 * kept loaded after, each set made into what's wanted of it, with whether a load is failing meanwhile. Undefined
 * until the first set loads
 */
const loaded = <T,>(index: Read<CoursesIndex>, isWanted: Read<boolean>, termsOf: (index: CoursesIndex, now: number) => TermEntry[], made: (index: CoursesIndex, terms: Term[]) => T) => {
  let wanted = false
  /** The index and its files for the day, once wanted, the same while those files are */
  const wantedTerms = r(() => {
    wanted ||= isWanted.value
    return wanted ? { index: index.value, entries: termsOf(index.value, dayStart(today.value)) } : undefined
  }, {
    // A newer index with the same files may have a newer calendar, and the files load again from the cache
    isEqual: (a, b) => a?.index.built === b?.index.built && isSameList(a?.entries.map(({ file }) => file) ?? [], b?.entries.map(({ file }) => file) ?? [])
  })
  const load = loadFile(TERM, () => {})
  /** Each set of terms wanted, loaded and made into what's wanted of it, kept while the next set loads or fails */
  const terms = resource(wantedTerms, async (wanted, signal) => {
    if (!wanted)
      return undefined
    const { index, entries } = wanted
    // Temporal with them, which every question of when a section meets is asked through (src/shared/temporal.mts)
    const [terms] = await Promise.all([Promise.all(entries.map(async entry => termOf(index, entry, await load(entry.file, signal)))), loadTemporal()])
    return made(index, terms)
  }, LOADING)
  return { value: r(() => terms.last.value?.value), hasFailed: r(() => terms.error.value !== undefined) }
}

/** The live terms of whichever index is newest and what's made of them, loaded once `isWanted` first holds */
export const createCourses = (index: Read<CoursesIndex>, isWanted: Read<boolean>) => {
  const { value: courses, hasFailed } = loaded(index, isWanted, (index, now) => activeTerms(index.terms, now, index.calendar), derive)
  return { courses, hasFailed }
}

/** The terms still to come of whichever index is newest, loaded once `isWanted` first holds */
export const createLaterTerms = (index: Read<CoursesIndex>, isWanted: Read<boolean>) =>
  loaded(index, isWanted, laterTerms, (_, terms) => terms).value
