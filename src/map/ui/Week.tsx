/** @jsxImportSource bruh/browser */

// The week from today (state/today.mts), every day of it, those with nothing on included. Today on the home ends with
// the days after it: tomorrow as a card in sky, saying how many events and what it leads with, then each day after as
// a tile with its count, gold where something of yours is on it, each opening the week at its day. The week's page is
// every day read down, each under its name, which stays at the top while its day scrolls under it, below a strip of
// the days that stays above them all, lights the one being read, and jumps to one. Each day is folded as the home folds
// today, what's yours washed in gold. A day's count is what's for going to, so practices aren't counted

import { own, r } from "bruh/reactive"
import type { DayList, Event, Pin } from "../../social/event.mts"
import { isUnset } from "../../social/marks.mts"
import { forGoing, leadsOf } from "../../social/series.mts"
import { type Day as CalendarDay, atClock, daysBetween, localDay } from "../../shared/time.mts"
import { ClockTime, Count, Counted, Day, relativeDay } from "../../shell/intl.tsx"
import { state } from "../state/map.mts"
import { today } from "../../shell/lifecycle.mts"
import { notLoaded } from "../../shell/observed.mts"
import { isSameList } from "../../shell/state.mts"
import { DayName, EventLines, Head } from "./Pages.tsx"

type Listed = DayList<Event | Pin>

/** How many things tomorrow's card names */
const LEADS = 3

/** Opens the week at a day */
const openAt = (day: CalendarDay) =>
  state.go({ kind: "week", day })

const hasYours = ({ events }: Listed) =>
  events.some(state.yours)

/** A day's mark that something of yours is on it, said in words, not by its gold alone */
const YoursMark = ({ listed }: { listed: Listed }) =>
  () => hasYours(listed) && <span class="yours-mark" role="img" aria-label="something of yours">★</span>

/**
 * What of the events couldn't load, said above today's list and the week's days, as without it a day would read as
 * quiet: UNH's events, the build's, or those students posted, the Worker's. Each is tried again on its own
 */
export const EventsFailing = () =>
  () => {
    const isUnh = state.isEventsMissing.value
    const isPins = state.isPinsFailing.value
    return (isUnh || isPins) &&
      <p class="muted" role="status">{notLoaded([isUnh && isPins ? "UNH's and students' events" : isUnh ? "UNH's events" : "students' events"])}</p>
  }

/** A day's count of what's for going to, or nothing while UNH's events couldn't load, which would make it too few */
const DayCount = ({ events }: { events: readonly (Event | Pin)[] }) =>
  () => !state.isEventsMissing.value && <Counted value={forGoing(events).length} one="event" other="events" />

/** A day as its heading and the card say it: "Tomorrow · Tue, Dec 1", or "Wed, Dec 2" beyond */
const DayTitle = ({ day }: { day: CalendarDay }) => {
  const away = daysBetween(today.value, day)
  return away >= 0 && away < 2
    ? <>{relativeDay(away)} · <Day of={day} weekday="short" month="short" day="numeric" /></>
    : <Day of={day} weekday="short" month="short" day="numeric" />
}

/** Tomorrow as a card in sky: its count, and the few things it leads with, yours starred, which opens the week at it */
const Tomorrow = ({ listed }: { listed: Listed }) => {
  const { day, events } = listed
  const count = forGoing(events).length
  // As of the day's start, so the card isn't made again as the clock moves today
  const leads = r(() => leadsOf(events, key => state.recurringKeys.value.has(key), state.yours, atClock(day, "00:00"), LEADS), { isEqual: isSameList })
  return (
    <button type="button" class="poster sky tomorrow" onclick={() => openAt(day)}>
      <span class="tomorrow-head">
        <span class="poster-label"><DayTitle day={day} /></span>
        <span class="tomorrow-count">{count ? <DayCount events={events} /> : () => !state.isEventsMissing.value && "Nothing yet"}<span aria-hidden="true"> ›</span></span>
      </span>
      {() => leads.value.length > 0 && <span class="tomorrow-leads">
        {leads.value.map(event =>
          <span class={state.yours(event) ? "tomorrow-lead gold" : "tomorrow-lead"}>
            <span class="tomorrow-time">{isUnset(event) ? "To pick" : localDay(event.start) === day ? <ClockTime at={new Date(event.start)} /> : "Ongoing"}</span>
            <span class="truncate">{event.title}</span>
          </span>
        )}
      </span>}
    </button>
  )
}

/**
 * A day after tomorrow as a tile: its weekday, its date large, and its count, gold and starred where something of
 * yours is on
 */
const DayTile = ({ listed }: { listed: Listed }) =>
  <li>
    <button type="button" class={r(() => ["day-tile", hasYours(listed) && "gold", !forGoing(listed.events).length && "quiet"].filter(Boolean).join(" "))} onclick={() => openAt(listed.day)}>
      <span class="day-tile-name"><YoursMark listed={listed} /><Day of={listed.day} weekday="short" /></span>
      <strong><Day of={listed.day} day="numeric" /></strong>
      <span class="day-tile-count"><DayCount events={listed.events} /></span>
    </button>
  </li>

/** The days after today, last on Today: tomorrow's card, then a tile a day for the rest of the week */
export const DaysAhead = () =>
  () => {
    const [, tomorrow, ...after] = state.week.value
    return tomorrow && <section class="days-ahead" aria-label="Coming up">
      <h2 class="eyebrow">Coming up</h2>
      <Tomorrow listed={tomorrow} />
      {after.length > 0 && <ul class="day-tiles" aria-label="Later this week">{after.map(listed => <DayTile listed={listed} />)}</ul>}
    </section>
  }

/** How many events are on tomorrow and the whole week, for the campus index (Campus.tsx) */
export const WeekFact = () =>
  () => {
    const counts = state.week.value.map(({ events }) => forGoing(events).length)
    return state.isEventsMissing.value ? "UNH's events couldn't load" : <><Count value={counts[1] ?? 0} /> tomorrow · <Count value={counts.reduce((sum, count) => sum + count, 0)} /> this week</>
  }

/** How fast a day's light falls off with its distance from what's being read, as a power of how near it is */
const FALLOFF = 2

/** The id a day's part of the week's page has */
const partOf = (day: CalendarDay) =>
  `week-${day}`

/** The week read down, each day under its name, below a strip of the days that jumps to one */
export const WeekView = () => {
  const opened = state.page.peek()
  state.focusAt({ kind: "week" }, undefined)
  /** The day asked for, where it's in the week, as one from a link days old may not be, which opens at today */
  const asked = opened?.kind === "week" ? state.week.peek().find(({ day }) => day === opened.day)?.day : undefined
  /** The day jumped to, which is the one being read, and where the page is kept as rows load, until the reader moves it */
  let picked = state.scrollTo.peek().top === 0 ? asked : undefined
  /** How much each day is being read, from 0 to 1, which the strip lights them by */
  const lights = r<ReadonlyMap<CalendarDay, number>>(new Map([[asked ?? today.peek(), 1]]))
  /** The day being read */
  const inView = r(asked ?? today.peek())

  const strip: HTMLElement =
    <nav class="sideways week-strip" aria-label="Days"><div>
      {() => state.week.value.map(listed =>
        <a
          class={r(() => hasYours(listed) ? "chip gold" : "chip")}
          href={`#${partOf(listed.day)}`}
          style={{ "--light": r(() => lights.value.get(listed.day) ?? 0) }}
          aria-current={r(() => inView.value === listed.day ? "true" : undefined)}
          onclick={(event: MouseEvent) => {
            event.preventDefault()
            jump(listed.day, true)
          }}
        >
          <YoursMark listed={listed} />
          {daysBetween(today.value, listed.day) < 2 ? <DayName day={listed.day} /> : <><Day of={listed.day} weekday="short" /> <Day of={listed.day} day="numeric" /></>}
        </a>
      )}
    </div></nav>

  // Stuck over the rows, and beneath it what they sink away under (index.css)
  const top: HTMLElement = <div class="week-top">{strip}</div>
  const fade: HTMLElement = <div class="week-fade" />

  const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches

  /**
   * Centers the strip on the day being read, only as that changes: kept moving with the scroll, a slow one would take it
   * by fractions of a px, which shimmer
   */
  let followed: CalendarDay | undefined
  const follow = (day: CalendarDay) => {
    if (day === followed)
      return
    // There from the start, then gliding from one to the next
    const behavior = followed && !isStill() ? "smooth" : "auto"
    inView.value = followed = day
    const chip = strip.querySelector<HTMLElement>(`[href="#${partOf(day)}"]`)
    if (chip)
      strip.scrollTo({ left: chip.offsetLeft + chip.offsetWidth / 2 - strip.clientWidth / 2, behavior })
  }

  /** Scrolls a day to just under the strip where it sticks, and marks one tapped in the page's link */
  const jump = (day: CalendarDay, isTapped = false) => {
    const body = strip.closest(".panel-body")
    const part = document.getElementById(partOf(day))
    if (!body || !part)
      return
    picked = day
    // Where the strip ends once it sticks, under the body's padding, which is the sheet's own header's
    const under = parseFloat(getComputedStyle(body).paddingTop) + top.offsetHeight
    body.scrollTo({ top: body.scrollTop + part.getBoundingClientRect().top - body.getBoundingClientRect().top - under, behavior: isTapped && !isStill() ? "smooth" : "auto" })
    look()
    if (isTapped)
      state.amend({ kind: "week", day })
  }

  /**
   * Lights each day less the farther it starts from what's being read: the top, whose day's name is stuck there, or where
   * the day jumped to starts, as the last days can be too short to reach the top. A day's light goes out with its name,
   * as the next pushes that up under the strip, and the day most read is always fully lit
   */
  const look = () => {
    const body = strip.closest(".panel-body")
    const days = state.week.peek().map(({ day }) => day)
    const parts = days.flatMap(day => document.getElementById(partOf(day)) ?? [])
    if (!body || !days.length || parts.length < days.length)
      return
    const under = top.getBoundingClientRect().bottom
    const room = body.getBoundingClientRect().bottom - under
    if (room <= 0)
      return
    // All's measured before any of it is styled, as a style set between two measures is worked out again for the second
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    // The fade comes over as much scroll as it reaches below a name, from where the first day's is stuck
    const come = Math.min(1, Math.max(0, (under - parts[0].getBoundingClientRect().top) / (2 * rem)))
    /** How much is left of what's over the fade, a name or the notice above them, on its way up under the strip */
    const leftOf = (over: HTMLElement, end: number) =>
      ({ over, left: Math.min(1, Math.max(0, (end - under) / over.offsetHeight)) })
    const notice = top.parentElement?.querySelector<HTMLElement>(".week-top + [role=status]")
    const noticed = notice ? [leftOf(notice, notice.getBoundingClientRect().bottom)] : []
    const shown = parts.map((part, i) => {
      const { top: start, bottom: end } = part.getBoundingClientRect()
      // Where it starts, in views down from the strip, and the first at the top before the page is scrolled
      return { day: days[i], from: i ? Math.max(0, (start - under) / room) : 0, ...leftOf(part.firstElementChild as HTMLElement, end) }
    })
    fade.style.setProperty("--come", `${come}`)
    // Each goes out as it leaves, so it's not seen past the strip
    for (const { over, left } of [...noticed, ...shown])
      over.style.opacity = `${left}`
    const jumped = shown.find(({ day }) => day === picked)
    const read = shown.map(({ from, left }) => left * (1 - Math.min(1, Math.abs(from - (jumped?.from ?? 0)))) ** FALLOFF)
    const best = Math.max(...read)
    const reading = jumped?.day ?? days[read.indexOf(best)]
    // On the way to a day jumped to, those passed are lit only once it's in view
    const isThere = !jumped || jumped.from < 1 && jumped.left > 0
    lights.value = new Map(days.map((day, i) => [day, day === reading ? 1 : isThere ? read[i] / (best || 1) : 0]))
    follow(reading)
  }

  const listening = new AbortController()
  own(() => listening.abort())

  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"])
    document.addEventListener(type, () => picked = undefined, { capture: true, passive: true, signal: listening.signal })
  // The sheet's body scrolling doesn't bubble, so it's heard on its way down
  document.addEventListener("scroll", ({ target }) => {
    if (target instanceof Element && target !== strip && target.contains(strip))
      look()
  }, { capture: true, passive: true, signal: listening.signal })
  // Once the days are laid out, and as they're drawn again, as students' events and the activities arrive, adding rows
  // and folding them, which WebKit doesn't anchor the scroll through. Returned to, the page stays where it was left
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (listening.signal.aborted)
      return
    const resized = new ResizeObserver(() => picked ? jump(picked) : look())
    // The page, and what it scrolls in, whose height is what a day's start is measured against
    for (const sized of [top.parentElement, top.closest(".panel-body")])
      if (sized)
        resized.observe(sized)
    listening.signal.addEventListener("abort", () => resized.disconnect())
  }))

  return <>
    <Head kind="Coming up" title="This week" />
    {fade}
    {top}
    <EventsFailing />
    {() => state.week.value.map(({ day, events }) =>
      <section id={partOf(day)} class="week-day" aria-labelledby={`${partOf(day)}-name`}>
        <h2 class="day-head" id={`${partOf(day)}-name`}>
          <span><DayTitle day={day} /></span>
          <span class="muted"><DayCount events={events} /></span>
        </h2>
        {events.length
          ? <ul class="rows"><EventLines events={events} day={day} /></ul>
          : () => !state.isEventsMissing.value && <p class="muted">Nothing listed.</p>}
      </section>
    )}
  </>
}
