/** @jsxImportSource bruh/browser */

// What's ahead: the academic calendar's deadlines, registration windows, breaks and term dates
// (src/courses/calendar.mts), home games, one-off events from UNH's pages, and what's yours further out, your finals
// among it where this device is told them (state/finals.mts). The home shows three rows at most, one of yours, one for
// everyone and one public event, then a row on to the term, and says the next date in Campus too (Campus.tsx). The
// week is the home's days ahead (Week.tsx). The term is a page of its own, by month, its registration windows
// narrowed to your class standing and its games only those you've saved, as the rest are Athletics' schedule, not a
// plan. Dates and finals in the next few days join Yours

import { r } from "bruh/reactive"
import type { Event } from "../../social/event.mts"
import { isGoing } from "../../social/saves.mts"
import { groupBy } from "../../shared/group.mts"
import { STANDINGS, type KeyDate, type Standing } from "../../courses/calendar.mts"
import { type Day as CalendarDay, addDays, dayStart, localDay } from "../../shared/time.mts"
import { today as currentDay } from "../../shell/lifecycle.mts"
import { isSameList } from "../../shell/state.mts"
import { Day } from "../../shell/intl.tsx"
import { state } from "../state/map.mts"
import { keeping, keyFrom, nowMs } from "./common.tsx"
import { EventRow, FinalRow, Head, Row } from "./Pages.tsx"

/** How many days ahead a deadline or a break joins Yours */
const DUE_DAYS = 3

/** How many weeks the term's page looks ahead */
const TERM_WEEKS = 16

const DATE_KIND: Record<KeyDate["kind"], string> = { deadline: "Deadline", registration: "Registration", break: "No classes", term: "Term" }

const STANDING: Record<Standing, string> = { "first-year": "First-years", sophomore: "Sophomores", junior: "Juniors", senior: "Seniors" }

/** A date as a row has it, to its last day where it's a break of days in a row */
type Dated = KeyDate & { until: CalendarDay }

const isForYou = (date: KeyDate, standing: Standing | null) =>
  !date.audience || !standing || date.audience === standing

/** The academic calendar's dates between two days, for your standing, a break of days in a row as one */
const datesFrom = (from: CalendarDay, to: CalendarDay, standing = state.standing.value) =>
  state.coursesIndex.value.calendar.dates
    .filter(date => date.day >= from && date.day < to && isForYou(date, standing))
    .reduce<Dated[]>((dates, date) => {
      const last = date.kind === "break" ? dates.findLast(({ kind }) => kind === "break") : undefined
      if (last && addDays(last.until, 1) === date.day) {
        last.until = date.day
        // Named by the holiday it's for, where a day of it says, over "No Classes"
        if (/Thanksgiving|Recess|Break|Holiday/.test(date.title) && !/Thanksgiving|Recess|Break|Holiday/.test(last.title))
          last.title = date.title
      }
      else
        dates.push({ ...date, until: date.day })
      return dates
    }, [])

export const DateRow = ({ date }: { date: Dated }) =>
  <Row
    class={`date date-${date.kind}`}
    time={<><Day of={date.day} month="short" day="numeric" /><small>{date.until > date.day ? <>– <Day of={date.until} month="short" day="numeric" /></> : <Day of={date.day} weekday="short" />}</small></>}
    what={date.title}
    sub={date.detail ?? DATE_KIND[date.kind]}
  />

/** Deadlines, registration and breaks in the next few days, in Yours as they're near */
export const dueSoon = () => {
  const today = localDay(nowMs())
  return datesFrom(today, addDays(today, DUE_DAYS + 1)).filter(({ kind }) => kind !== "term")
}

/** Your finals from one day to before another, but those over by epoch ms `after`, soonest first */
const finalsBetween = (from: CalendarDay, to: CalendarDay, after: number) =>
  state.yourFinals.value.filter(({ final, event }) => final.day >= from && final.day < to && event.end > after)

/** Your finals in the next few days, in Yours as they're near */
export const finalsSoon = () => {
  const today = localDay(nowMs())
  return finalsBetween(today, addDays(today, DUE_DAYS + 1), nowMs())
}

/** A game at home: Athletics', at a place on the map */
const isHomeGame = ({ source, place }: Pick<Event, "source" | "place">) =>
  source === "athletics" && place !== undefined

/**
 * The events between two days worth planning for: yours, saved or going, and the public ones, home games and one-offs
 * from UNH's pages
 */
const eventsBetween = (from: CalendarDay, to: CalendarDay) =>
  [...state.events.value.events, ...state.pins.value].flatMap(event => {
    const day = localDay(event.start)
    if (day < from || day >= to)
      return []
    const mine = state.isSessionSaved(event) || isGoing(event)
    const highlight = isHomeGame(event) || event.source === "curated" && !state.activityOf(event)
    return mine || highlight ? [{ event, day, mine, highlight }] : []
  }).sort((a, b) => a.event.start - b.event.start)

/** The next date on the academic calendar for everyone, which the campus index says of the term (Campus.tsx) */
export const nextDate = () => {
  const today = currentDay.value
  return datesFrom(today, addDays(today, TERM_WEEKS * 7)).find(date => !date.audience && date.kind !== "registration")
}

/** The soonest of yours, for everyone, and a public event, from after the days Yours has, soonest first */
const picksAhead = () => {
  const today = currentDay.value
  const from = addDays(today, DUE_DAYS + 1)
  const to = addDays(today, TERM_WEEKS * 7)
  const dates = datesFrom(from, to)
  const events = eventsBetween(from, to)
  const opening = dates.find(date => date.kind === "registration" && date.audience === state.standing.value)
  const saved = events.find(item => item.mine)
  const [first] = finalsBetween(from, to, dayStart(from))
  const final = first && { day: first.final.day, yours: first }
  const personal = [saved, opening, final].flatMap(item => item ? [item] : []).sort((a, b) => a.day.localeCompare(b.day))[0]
  const campus = dates.find(date => !date.audience && date.kind !== "registration")
  const highlight = events.find(item => item.highlight && item !== personal)
  return [personal, campus, highlight].flatMap(item => item ? [item] : []).sort((a, b) => a.day.localeCompare(b.day))
}

type Picked = ReturnType<typeof picksAhead>[number]

/** What a pick is, as its row's kept by: the event, the final's sitting, or the date */
const keyOf = (pick: Picked) =>
  "event" in pick ? pick.event : "yours" in pick ? keyFrom(pick.yours.section, pick.yours.final) : keyFrom(pick.day, pick.title)

/**
 * Plan ahead on the home: the picks, each row kept as it was while it's still picked, and the row on to the term, the
 * same row throughout, so neither moves under a tap as what's ahead is drawn again
 */
export const PlanAhead = () => {
  const picks = r(picksAhead, { isEqual: (a, b) => isSameList(a, b, (a, b) => keyOf(a) === keyOf(b)) })
  const isAny = r(() => picks.value.length > 0)
  const rows = keeping<unknown>()
  const list =
    <ul class="rows ahead">
      {() => rows(row => picks.value.map(pick => row(keyOf(pick), () => "event" in pick ? <EventRow event={pick.event} day="" /> : "yours" in pick ? <FinalRow yours={pick.yours} /> : <DateRow date={pick} />)))}
      <Row class="onward" what="Full term" sub="Deadlines, breaks, and games by month" standing="›" onclick={() => state.go({ kind: "ahead" })} />
    </ul>
  return () => isAny.value && <>
    <h2 class="eyebrow">Plan ahead</h2>
    {list}
  </>
}

export const AheadView = () => {
  state.focusAt({ kind: "ahead" }, undefined)
  return () => {
    // From today, a deadline tonight and a final over this morning included, as the day's still the term's
    const today = currentDay.value
    const to = addDays(today, TERM_WEEKS * 7)
    const standing = state.standing.value
    const from = today
    const items = [
      ...datesFrom(from, to, standing).map(date => ({ day: date.day, row: <DateRow date={date} /> })),
      ...eventsBetween(from, to)
        .filter(({ event, mine }) => mine || !isHomeGame(event))
        .map(({ day, event }) => ({ day, row: <EventRow event={event} day="" /> })),
      ...finalsBetween(from, to, dayStart(from)).map(yours => ({ day: yours.final.day, row: <FinalRow yours={yours} /> }))
    ].sort((a, b) => a.day.localeCompare(b.day))
    const months = groupBy(items, ({ day }) => day.slice(0, 7))
    return <>
      <Head kind="This term" title="Plan ahead" />
      <div class="chips standing" role="group" aria-label="Your class standing">
        <button type="button" class="chip" aria-pressed={standing === null ? "true" : "false"} onclick={() => void state.standing.edit(() => null)}>All windows</button>
        {STANDINGS.map(one => <button type="button" class="chip" aria-pressed={standing === one ? "true" : "false"} onclick={() => void state.standing.edit(() => one)}>{STANDING[one]}</button>)}
      </div>
      <p class="view-facts muted">{standing ? `Registration windows for ${STANDING[standing].toLowerCase()}. ` : "Every registration window. "}Shared across your linked devices.</p>
      {[...months].map(([month, rows]) => <>
        <h2 class="eyebrow"><Day of={`${month}-01`} month="long" /></h2>
        <ul class="rows ahead">{rows.map(({ row }) => row)}</ul>
      </>)}
      <p class="view-foot muted">From UNH's academic calendar and UNH's pages.</p>
    </>
  }
}
