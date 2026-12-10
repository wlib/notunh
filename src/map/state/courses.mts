// The courses on the map, each loaded only once something asks: the live terms (src/courses/browser/terms.mts), for
// search, a section's, person's, room's, course's or place's page, a saved section, or a class reminder; the terms to
// come, for a course's page or one of their sections; the prerequisites, for a section's or course's page; the
// programs' list, for a course's or program's page, and each program's file as it's opened. And the sections saved
// (src/courses/saved.mts), with your classes for the rest of today, or else your next, and how a class reminder's
// queue resolves. Classes are never markers or rows in the week: only yours are, in Yours. Reactive values only, no DOM

import { type Read, getScope, r, runIn } from "bruh/reactive"
import { createCourses, createLaterTerms, laterTerms } from "../../courses/browser/terms.mts"
import { type Dated, SAVED, SavedFormat, datedFrom, nextOf, parseKey, resolverOf, savedIn, withSaved, withoutSaved } from "../../courses/saved.mts"
import type { Found } from "../../courses/search.mts"
import { createPrereqs, createProgram, createPrograms } from "../../programs/browser/prereqs.mts"
import type { Program } from "../../programs/program.mts"
import type { Resolver } from "../../reminders/queue.mts"
import { dayStart } from "../../shared/time.mts"
import { today } from "../../shell/lifecycle.mts"
import type { MapData } from "./data.mts"
import { synced } from "../../shell/sync.mts"

export const createCoursesState = ({ coursesIndex, prereqsIndex, now }: Pick<MapData, "coursesIndex" | "prereqsIndex"> & { now: Read<number> }) => {
  /** Whether anything has asked for the courses yet */
  const isAsked = r(false)
  const savedKeys = synced(SAVED, SavedFormat)
  const { courses, hasFailed } = createCourses(coursesIndex, r(() => isAsked.value || savedKeys.value.length > 0))
  /** Whether a term's file is failing to load, or the index couldn't, which leaves the empty one it falls back to */
  const coursesFailed = r(() => hasFailed.value || coursesIndex.value.built === 0)

  /** Loads the live terms, if nothing has yet */
  const wantCourses = () => {
    if (!isAsked.peek())
      isAsked.value = true
  }

  /**
   * The terms still to come, as the index lists them, and once wanted, loaded: by a page, or as soon as a section of
   * one is saved, so it's listed with the rest
   */
  const laterAsked = r(false)
  const laterListed = r(() => laterTerms(coursesIndex.value, dayStart(today.value)))
  const isLaterSaved = r(() => savedKeys.value.some(key => laterListed.value.some(term => term.code === parseKey(key)?.term)))
  const later = createLaterTerms(coursesIndex, r(() => laterAsked.value || isLaterSaved.value))
  const wantLater = () => {
    if (!laterAsked.peek())
      laterAsked.value = true
  }

  /**
   * The sections saved here among the terms not over, each class once, a term yet to begin among them as the calendar
   * feed has it: a term past its end has dropped out
   */
  const saved = r((): Found[] => courses.value ? savedIn(savedKeys.value, [...courses.value.terms, ...isLaterSaved.value ? later.value ?? [] : []]) : [])
  const save = (found: Found) =>
    void savedKeys.edit(keys => withSaved(keys, found))
  const unsave = (found: Found) =>
    void savedKeys.edit(keys => withoutSaved(keys, found))

  /** Your saved classes for Yours: the rest of today's, one under way among them, or else the next to start */
  const classes = r((): Dated[] => {
    const live = courses.value
    if (!live)
      return []
    const at = now.value * 1000
    const today = datedFrom(saved.value, live.calendar, at, 1)
    const next = today.length ? undefined : nextOf(saved.value, live.calendar, at)
    return next ? [next] : today
  })

  /** A class reminder's visits to come, by its section's key, from the courses as they are now, or nothing while its term is still to load */
  const resolveClass: Resolver = key => {
    const live = courses.peek()
    if (!live)
      return
    const code = parseKey(key)?.term
    const isLater = laterListed.peek().some(term => term.code === code)
    if (isLater)
      wantLater()
    const terms = isLater ? later.peek() : live.terms
    return terms && resolverOf(terms, live.calendar, () => now.peek() * 1000)(key)
  }

  /** The prerequisites, once a page has wanted them, swapped for a newer index's as it comes */
  const prereqsAsked = r(false)
  const prereqs = createPrereqs(prereqsIndex, prereqsAsked)
  const wantPrereqs = () => {
    if (!prereqsAsked.peek())
      prereqsAsked.value = true
  }

  /** The list of programs, once a page has wanted it, and each program's file by its own, loaded once and kept */
  const programsAsked = r(false)
  const { value: programs, hasFailed: programsFailed } = createPrograms(prereqsIndex, programsAsked)
  const wantPrograms = () => {
    wantPrereqs()
    if (!programsAsked.peek())
      programsAsked.value = true
  }
  // Each as long as the courses' state, whichever view asked first
  const scope = getScope()
  const programFiles = new Map<string, { value: Read<Program | undefined>, hasFailed: Read<boolean> }>()
  const programIn = (file: string) => {
    if (!programFiles.has(file))
      programFiles.set(file, runIn(scope, () => createProgram(file)))
    return programFiles.get(file)!
  }

  return { courses, coursesFailed, wantCourses, later, laterTerms: laterListed, wantLater, savedKeys, saved, save, unsave, classes, resolveClass, prereqs, wantPrereqs, programs, programsFailed, wantPrograms, programIn }
}
