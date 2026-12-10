// Your finals (src/courses/finals.mts), as the Worker tells a device with a verified UNH address: each live term's,
// asked for once the device is known to be one (You.tsx) and kept on this device alone, so a section's page and your
// finals show offline in finals week too. The Worker saying the device isn't one, or refusing it, as once the address
// is forgotten or the device is no one's, forgets them here, and a term no longer live is dropped as the rest are asked
// for. What's read of them: a section's sittings, or why a term's aren't known (not published yet, or couldn't be had),
// and your saved sections' as events, soonest first, with those that clash. Reactive values only, no DOM

import { type Read, r } from "bruh/reactive"
import * as v from "valibot"
import { type CoursesIndex, type CourseEvent, type Section, type Term, activeTerms } from "../../courses/course.mts"
import { type Final, Told, conflicting, eventOfFinal, finalsOf } from "../../courses/finals.mts"
import type { Found } from "../../courses/search.mts"
import { finalsIn } from "../../social/browser/api.mts"
import { store, stored } from "../../shell/state.mts"

/** Where this device keeps the finals it's been told, by term, never synced */
const KEPT = "finals"

const Kept = v.record(v.string(), Told)

/** A sitting of one of your finals: its section, and the event it is */
export type YourFinal = Found & { final: Final, event: CourseEvent, clashes: boolean }

export const createFinals = ({ coursesIndex, saved, now }: { coursesIndex: Read<CoursesIndex>, saved: Read<Found[]>, now: Read<number> }) => {
  const told = r<Record<string, Told>>((() => {
    const kept = v.safeParse(Kept, stored(KEPT))
    return kept.success ? kept.output : {}
  })())
  const keep = (finals: Record<string, Told>) => {
    told.value = finals
    store(KEPT, finals)
  }

  /** The terms whose finals this device was last told aren't published yet, or couldn't be asked for, by code */
  const missing = r<Record<string, "unpublished" | "failed">>({})
  const miss = (code: string, why?: "unpublished" | "failed") => {
    const { [code]: before, ...rest } = missing.peek()
    if (before !== why)
      missing.value = why ? { ...rest, [code]: why } : rest
  }

  /** Forgets every term's, as a device that isn't verified is told none */
  const forgetFinals = () => {
    missing.value = {}
    if (Object.keys(told.peek()).length)
      keep({})
  }

  /**
   * Asks the Worker for each live term's finals, as a device it says is verified, keeping only the live terms'; a
   * refusal forgets every term's, and the reading already kept changes nothing, so what shows it stays as it is
   */
  const askFinals = () => {
    const codes = activeTerms(coursesIndex.peek().terms, now.peek() * 1000, coursesIndex.peek().calendar).map(({ code }) => code)
    if (Object.keys(told.peek()).some(code => !codes.includes(code)))
      keep(Object.fromEntries(Object.entries(told.peek()).filter(([code]) => codes.includes(code))))
    for (const code of codes)
      finalsIn(code).then(answer => {
        if (answer === null)
          return forgetFinals()
        miss(code, answer ? undefined : "unpublished")
        const { [code]: before, ...rest } = told.peek()
        if (answer?.fetched !== before?.fetched)
          keep(answer ? { ...rest, [code]: answer } : rest)
      }, () => miss(code, "failed"))
  }

  /** A section's final, each sitting, once told */
  const finalsOfSection = (term: Pick<Term, "code">, section: Section) =>
    finalsOf(told.value[term.code]?.finals, section)

  /**
   * Why a term's finals aren't known here, where they aren't: not published yet, or couldn't be asked for, the last
   * kept, if any, being what's shown meanwhile
   */
  const finalsMissing = (term: Pick<Term, "code">) =>
    told.value[term.code] ? undefined : missing.value[term.code]

  /** Your saved sections' finals, each sitting, soonest first, those overlapping another's said to clash */
  const yourFinals = r((): YourFinal[] => {
    const sittings = saved.value.flatMap(({ term, section }) =>
      finalsOf(told.value[term.code]?.finals, section).map(final => ({ term, section, final, crn: section.crn, event: eventOfFinal(term, section, final) })))
    const clashing = conflicting(sittings)
    return sittings.map(({ crn, ...sitting }, i) => ({ ...sitting, clashes: clashing.has(sittings[i]) }))
      .sort((a, b) => a.event.start - b.event.start)
  })

  return { askFinals, forgetFinals, finalsOfSection, finalsMissing, yourFinals }
}
