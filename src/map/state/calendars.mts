// Your calendars on the map: those you've imported (src/courses/imported.mts), kept on this device alone, each event
// matched to the section it's a meeting of and the place it's at once the courses have loaded, for the week in You
// and the next of them in Yours that isn't a class you've saved, which is told as that; and the address of your own feed, of your saved sections and the events you're
// going to (worker/calendar.mts), by a token made the first time it's asked for and kept as one of your things, so
// your other devices share it. Reactive values only, no DOM

import { type Read, r } from "bruh/reactive"
import { addressOf, fetchCalendar, readCalendar } from "../../courses/browser/calendars.mts"
import type { Courses } from "../../courses/browser/terms.mts"
import { type DatedImport, type Kept, type Match, KEY, STALE_MS, createMatcher, importedOn, isClassAt, keptOf, readKept, withKept } from "../../courses/imported.mts"
import { datedFrom } from "../../courses/saved.mts"
import type { Found } from "../../courses/search.mts"
import { placeMatcher } from "../../social/aliases.mts"
import { calendarPath } from "../../social/calendar.mts"
import { placeNames } from "../../social/event.mts"
import { randomBase64Url } from "../../shared/base64url.mts"
import { FEED, FeedToken } from "../../shared/sync.mts"
import { loadTemporal } from "../../shared/temporal.mts"
import type { Day } from "../../shared/time.mts"
import * as v from "valibot"
import { today } from "../../shell/lifecycle.mts"
import { remembered } from "../../shell/state.mts"
import { prefs, sync, synced, things } from "../../shell/sync.mts"
import type { MapData } from "./data.mts"

/** An imported event on a day, with what it's matched to */
export type Imported = DatedImport & { match: Match }

/** How many days from today the next imported event is looked for */
const AHEAD = 7

export const createCalendars = ({ gazetteer, courses, saved, wantCourses, now }: Pick<MapData, "gazetteer"> & { courses: Read<Courses | undefined>, saved: Read<Found[]>, wantCourses: () => void, now: Read<number> }) => {
  const calendars = remembered<Kept[]>(KEY, readKept)

  /** Whether Temporal is here, which an event's days are asked through: loaded once there's a calendar to read */
  const isReady = r(false)
  const ready = () =>
    loadTemporal().then(() => void (isReady.value = true))
  // Matching reads the courses, which anyone with a calendar here wants
  if (calendars.peek().length) {
    wantCourses()
    ready().catch(() => {})
  }

  const matcher = r(() => {
    const live = courses.value
    return live && createMatcher(live.terms, live.calendar, placeMatcher(placeNames(gazetteer.value)))
  })

  /** The imported events starting on some Durham days from one, soonest first, each matched once the courses have loaded */
  const importsOn = (from: Day, days: number): Imported[] =>
    isReady.value ? importedOn(calendars.value.flatMap(({ events }) => events), from, days).map(dated => ({ ...dated, match: matcher.value?.(dated.event, from) ?? {} })) : []

  /**
   * The coming days' imported events, read once a day, and the next of them not yet over, for Yours, but a saved
   * section's class, which Yours tells as that or leaves for its day
   */
  const coming = r(() => importsOn(today.value, AHEAD))
  const nextImport = r(() => {
    const at = now.value * 1000
    const left = coming.value.filter(({ end }) => end > at)
    const classes = left.length && courses.value ? datedFrom(saved.value, courses.value.calendar, at, AHEAD) : []
    return left.find(one => !classes.some(({ event, section }) => isClassAt(one, section, event.start)))
  })

  const keep = (one: Kept) => {
    calendars.value = withKept(calendars.peek(), one)
    wantCourses()
    return one
  }

  /** Imports a calendar from its address or a file, or rejects saying why not */
  const importCalendar = async (from: { url: string } | { file: File }) => {
    await ready()
    if ("file" in from)
      return keep(keptOf(await readCalendar(from.file), { name: from.file.name.replace(/\.ics$/i, "") }, Date.now()))
    const url = addressOf(from.url)
    if (!url)
      throw new Error("That isn't a calendar's link.")
    return keep(keptOf(await fetchCalendar(url.href), { url: url.href, name: url.hostname }, Date.now()))
  }

  const forgetCalendar = (id: string) =>
    calendars.value = calendars.peek().filter(other => other.id !== id)

  /** Reads again the calendars with an address that were read a while ago, keeping what's here where one can't be read */
  const refreshCalendars = () =>
    ready().then(() => Promise.all(calendars.peek().filter(({ url, at }) => url && Date.now() - at > STALE_MS).map(({ url, name }) =>
      fetchCalendar(url!).then(ics => keep(keptOf(ics, { url, name }, Date.now())), () => {}))), () => {})

  /** Your feed's token, once it's been asked for here or on another device of yours, and whether the Worker has it yet */
  const feedToken = synced<string | null>(FEED, stored => v.is(FeedToken, stored) ? stored : null)
  /** Whether a token is being made here, whose address isn't given out till the Worker has it */
  const isMaking = r(false)
  const isFeedKept = r(() => !isMaking.value && prefs.doc.value !== undefined && !prefs.doc.value.unsent.includes(FEED))
  const feedPath = r(() => isFeedKept.value && feedToken.value ? calendarPath("feed", feedToken.value) : null)
  const isFeedPending = async () =>
    (await things.read()).unsent.includes(FEED)

  /**
   * Makes your feed's token, anew where there's one, which ends the old address, and gives its address out only once
   * the Worker has it, so no calendar asks by it too soon: sent now, and once more where an exchange already under
   * way went without it
   */
  const makeFeed = async () => {
    isMaking.value = true
    try {
      const token = randomBase64Url(16)
      await feedToken.edit(() => token)
      await sync()
      if (await isFeedPending())
        await sync()
      if (await isFeedPending())
        throw new Error("Couldn't reach notunh.")
      return calendarPath("feed", feedToken.peek()!)
    }
    finally {
      isMaking.value = false
    }
  }

  return { calendars, importsOn, nextImport, importCalendar, forgetCalendar, refreshCalendars, feedPath, makeFeed }
}
