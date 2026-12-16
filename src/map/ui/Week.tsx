/** @jsxImportSource bruh/browser */

// The week from today (state/today.mts), every day of it, those with nothing on included. Today on the home ends with
// the days after it: tomorrow as a card in sky, saying how many events and what it leads with, then each day after as
// a tile with its count, gold where something of yours is on it, each opening the week at its day. The week's page is
// every day read down, each under its name, which stays at the top while its day scrolls under it, below a strip of
// the days that stays above them all, lights the one in view, and jumps to one. Each day is folded as the home folds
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

/** The id a day's part of the week's page has */
const partOf = (day: CalendarDay) =>
  `week-${day}`

/** The week read down, each day under its name, below a strip of the days that jumps to one */
export const WeekView = () => {
  const opened = state.page.peek()
  state.focusAt({ kind: "week" }, undefined)
  /** The day asked for, where it's in the week, as one from a link days old may not be, which opens at today */
  const asked = opened?.kind === "week" ? state.week.peek().find(({ day }) => day === opened.day)?.day : undefined
  /** The day whose part is at the top, which the strip lights */
  const inView = r(asked ?? today.peek())

  const strip: HTMLElement =
    <nav class="chips week-strip" aria-label="Days">
      {() => state.week.value.map(listed =>
        <a
          class={r(() => hasYours(listed) ? "chip gold" : "chip")}
          href={`#${partOf(listed.day)}`}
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
    </nav>

  /** Scrolls a day's heading to just under the strip where it sticks, and marks the day in the page's link */
  const jump = (day: CalendarDay, isTapped = false) => {
    const body = strip.closest(".panel-body")
    const head = document.getElementById(`${partOf(day)}-name`)
    if (!body || !head)
      return
    // Where the strip ends once it sticks, under the body's padding, which is the sheet's own header's
    const under = parseFloat(getComputedStyle(body).paddingTop) + strip.offsetHeight
    const top = body.scrollTop + head.getBoundingClientRect().top - body.getBoundingClientRect().top - under
    const isSmooth = isTapped && !matchMedia("(prefers-reduced-motion: reduce)").matches
    body.scrollTo({ top, behavior: isSmooth ? "smooth" : "auto" })
    inView.value = day
    if (isTapped)
      state.amend({ kind: "week", day })
  }

  const listening = new AbortController()
  own(() => listening.abort())

  // Opened at a day, it's scrolled there once the days are laid out, and kept there as the days above it are drawn
  // again, as students' events and the activities arrive, adding rows and folding them, which WebKit doesn't anchor the
  // scroll through, till the reader scrolls or presses a key; returned to, it stays where it was left
  if (asked && state.scrollTo.peek().top === 0)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const anchoring = new ResizeObserver(() => jump(asked))
      anchoring.observe(strip.parentElement ?? strip)
      const letGo = new AbortController()
      const stop = () => {
        anchoring.disconnect()
        letGo.abort()
      }
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"])
        document.addEventListener(type, stop, { capture: true, passive: true, signal: letGo.signal })
      listening.signal.addEventListener("abort", stop, { signal: letGo.signal })
    }))

  // The last day whose part has reached the strip is the one in view, and at the page's foot the last is. Heard as the
  // sheet's body scrolls, which doesn't bubble, so on its way down
  document.addEventListener("scroll", ({ target }) => {
    if (!(target instanceof Element) || !target.contains(strip))
      return
    const under = strip.getBoundingClientRect().bottom + 1
    const days = state.week.peek().map(({ day }) => day)
    const isFoot = target.scrollTop + target.clientHeight >= target.scrollHeight - 2 && target.scrollTop > 0
    const day = isFoot ? days.at(-1) : days.findLast(day => (document.getElementById(partOf(day))?.getBoundingClientRect().top ?? Infinity) <= under) ?? days[0]
    if (day && day !== inView.peek()) {
      inView.value = day
      // Its chip in view in the strip, which scrolls sideways
      const chip = strip.querySelector<HTMLElement>(`[href="#${partOf(day)}"]`)
      if (chip)
        strip.scrollTo({ left: chip.offsetLeft - strip.clientWidth / 2 + chip.offsetWidth / 2 })
    }
  }, { capture: true, passive: true, signal: listening.signal })

  return <>
    <Head kind="Coming up" title="This week" />
    {strip}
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
