/** @jsxImportSource bruh/browser */

// The pages the sheet shows over the home, each at a link of its own (link.mts): a section, which leads with its next
// meeting, then its final, which only a device with a verified UNH email is told (state/finals.mts); an instructor,
// with their next scheduled class and their week; a room, whether it's free and what's booked and scheduled there
// (Rooms.tsx); a course, with what it needs and unlocks, the programs naming it, and its sections, the next term's too;
// a place, with what's on there, the stop beside it and its own facts; an event, with Going for one made here; parking
// near a place, and a parking area (Parking.tsx); a program, a planning view of its own (Program.tsx); a stop and a bus
// (StopView.tsx, BusView.tsx); directions (Directions.tsx); a new event, or one of yours to edit (NewEvent.tsx); you
// (You.tsx); the buses (Buses.tsx); and dining, laundry and classes as the campus has them now (Campus.tsx). Each
// offers Directions and Remind for the visit it leads with, which need nothing saved, and where to park for it, and
// says where it is, which the map marks. What's said of a person is their scheduled teaching from the registrar's
// sections, and of a room 25Live doesn't book its classes, which never make it free

import { notLoaded } from "../../shell/observed.mts"
import { isSameJson, isSameList } from "../../shell/state.mts"
import type { BruhChild } from "bruh/browser"
import { type MaybeReactive, type Read, type Write, isReactive, r, untrack, watch } from "bruh/reactive"
import type { Page } from "../link.mts"
import { urlOf } from "../link.mts"
import { state } from "../state/map.mts"
import { type CourseEvent, type Meeting, type Section, type Term, KINDS, codeOf, courseOf, meetingSpan, meets, registrarUrl, rmpUrl, standing } from "../../courses/course.mts"
import type { Courses } from "../../courses/browser/terms.mts"
import { type Person, nextTeaching } from "../../courses/people.mts"
import { mailto } from "../../courses/email.mts"
import { type Dated, datedFrom, daysOf, isSaved, keyOf, oneOffsOf, patternsOf } from "../../courses/saved.mts"
import { coursesOf, roomParts, whereAfter } from "../../courses/rooms.mts"
import { type Room, eventOfFinal } from "../../courses/finals.mts"
import type { YourFinal } from "../state/finals.mts"
import { reqsOf } from "../../programs/prereqs.mts"
import { townOf } from "../../places/durham.mts"
import { type Event, type Pin, LINGER, WEEK, calendarOf, eventById, gazetteerPlaceOf, isCampusWide, isPinId, placeOf, upcoming, whereOf } from "../../social/event.mts"
import { placesIn } from "../../places/gazetteer.mts"
import { calendarPath } from "../../social/calendar.mts"
import { slugIn } from "../../social/curated.mts"
import { isUnset } from "../../social/marks.mts"
import { isPractice } from "../../social/sport.mts"
import { type Fold, type FoldKind, folded, seriesOf } from "../../social/series.mts"
import * as social from "../../social/browser/api.mts"
import { share as shareStory } from "../../social/story.mts"
import { Asked, Going, Moderate, SHARED, Times, acting, following } from "../../social/ui.tsx"
import { Opens, WallClock } from "../../dining/ui/common.tsx"
import { boardableStops } from "../../transit/feed.mts"
import { distance } from "../../geo/projection.mts"
import { walkSeconds } from "../../routing/walks.mts"
import { type Occurrence, type Visit, thereBy, visitOf } from "../../shared/visit.mts"
import { type Day as CalendarDay, TIME_ZONE, addDays, clockOf, daysBetween, localDay } from "../../shared/time.mts"
import { today as currentDay } from "../../shell/lifecycle.mts"
import { type Place, findByName } from "../../places/search.mts"
import { type Chapter, chapterNamed } from "../../places/chapters.mts"
import { servicesAt } from "../../places/services.mts"
import { CATEGORIES, eraParts, profileNamed, statusText } from "../../places/profiles.mts"
import { ClockRange, ClockTime, Count, Counted, Day, DayRange, List, Minutes, Weekdays, clockText, relativeDay } from "../../shell/intl.tsx"
import { capture } from "../../shell/usage.tsx"
import { Icon } from "../../shell/ui.tsx"
import { keeping, keyFrom, leaveFor, minutes, nowMs, walkTo } from "./common.tsx"
import { RemindClass, RemindPlace, RemindVisit } from "./Remind.tsx"
import { AreaPageView, ParkingView, parkingFor } from "./Parking.tsx"
import { Group } from "./Courses.tsx"
import { ProgramView, ProgramsLine } from "./Program.tsx"
import { RouteBadge } from "./common.tsx"
import { Soon, StopView, departuresFrom } from "./StopView.tsx"
import { BusView } from "./BusView.tsx"
import { DirectionsView } from "./Directions.tsx"
import { NewEventView } from "./NewEvent.tsx"
import { YouView, verified } from "./You.tsx"
import { BusesView } from "./Buses.tsx"
import { CalendarLine } from "./Calendars.tsx"
import { RoomView, SpacesHere } from "./Rooms.tsx"
import { NewEvent } from "./Home.tsx"
import { ActivityView, ExploreView, PartOf, SeriesHere } from "./Explore.tsx"
import { WeekView } from "./Week.tsx"
import { AheadView } from "./Ahead.tsx"
import { ClassesView, DiningView, LaundryView, PlaceGlance } from "./Campus.tsx"
import { PhonesView } from "./Phones.tsx"
import { About, PhotoCredits, Photos, Rating } from "./Profile.tsx"
import { FinalScore, SportsView } from "./Sports.tsx"
import { againstOf } from "../sports.mts"

/** A notice for the page shown, like a link copied */
const notice = r<string>()

/**
 * Each pin as the Worker last told this device of it, whether it's yours, going, and what you marked included, which
 * no list says: what its page shows at once while it asks again, and what Edit opens
 */
const known = new Map<string, Pin>()

/** What the Worker answered of a pin, kept; none for one gone */
export const learn = (id: string, pin: Pin | undefined) =>
  pin ? known.set(id, pin) : known.delete(id)

/**
 * An event by its id, or another calendar's id for it, if it's one of the build's, a game played, or a pin listed, as
 * it is there, so its page shows at once, and follows the lists as they change
 */
const listedEvent = (id: string): Event | Pin | undefined =>
  eventById([...state.pins.value, ...state.events.value.events, ...state.events.value.games], id)

/** Minutes after midnight on Durham's clock as a range, "2:10 – 3:30 PM", as the registrar's patterns are */
export const Hours = ({ start, end }: Pick<Meeting, "start" | "end">) =>
  <ClockRange from={new Date(start * 60_000)} to={new Date(end * 60_000)} timeZone="UTC" />

/** A Durham day as a row says it: "Today", "Tomorrow", "Thu" within the week, or "Nov 28" beyond it */
export const DayName = ({ day }: { day: string }) => {
  const away = daysBetween(currentDay.value, day)
  return (
    away >= 0 && away < 2 ? <>{relativeDay(away)}</> :
    away >= 0 && away < 7 ? <Day of={day} weekday="short" /> :
                            <Day of={day} month="short" day="numeric" />
  )
}

/** What the Tab key may stop at */
const STOPS = "a[href], button, input, select, textarea, [tabindex]"

/** The element the Tab key stops at next after one, or before it, as the page is now, if any */
export const stopAfter = (from: HTMLElement, isBack = false): HTMLElement | undefined => {
  const stops = [...document.querySelectorAll<HTMLElement>(STOPS)]
    .filter(stop => stop === from || stop.tabIndex >= 0 && !stop.matches(":disabled") && stop.getClientRects().length > 0 && !stop.closest("[inert]"))
  return stops[stops.indexOf(from) + (isBack ? -1 : 1)]
}

/**
 * A chip saying what's picked with the native picker laid invisibly over it, so a tap anywhere on it opens the
 * picker, which shows the value given whatever was picked in it before. Named, it's a form's field. One stop of the
 * Tab key, as a chip is, where a browser would stop at each part of a date or a time; pressed, as a day picked,
 * it's drawn so, its value saying what
 */
export const PickChip = ({ type, name, label, value, min, max, isPressed, onpick, children }: {
  type: "date" | "time", name?: string, label: string, value: Read<string>, min?: string, max?: string,
  isPressed?: Read<boolean>, onpick: (value: string) => void, children: BruhChild
}) => {
  const input: HTMLInputElement =
    <input
      type={type}
      name={name}
      min={min}
      max={max}
      aria-label={label}
      onclick={() => input.showPicker?.()}
      onkeydown={event => {
        const next = event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey ? stopAfter(input, event.shiftKey) : undefined
        if (next) {
          event.preventDefault()
          next.focus()
        }
      }}
      // What's picked is taken as it may be, and the field shows what that made of it, as iOS's Reset empties it
      onchange={() => {
        onpick(input.value)
        input.value = value.peek()
      }}
    />
  watch([value], () => {
    input.value = value.value
  })
  return <label class={isPressed ? r(() => isPressed.value ? "chip pick pressed" : "chip pick") : "chip pick"}>{children}{input}</label>
}

/** Today, tomorrow, or any other day up to a last, as chips, the other day picked natively; named, it's a form's field */
export const DayChips = ({ day, last, name, onpick }: { day: Write<CalendarDay>, last?: CalendarDay, name?: string, onpick?: () => void }) => {
  const today = localDay(nowMs())
  const tomorrow = addDays(today, 1)
  const pick = (picked: CalendarDay) => {
    day.value = picked
    onpick?.()
  }
  return (
    <div class="sideways days" role="group" aria-label="Day"><div>
      {[today, tomorrow].map(shown =>
        <button type="button" class="chip" aria-pressed={r(() => day.value === shown ? "true" : "false")} onclick={() => pick(shown)}>
          <DayName day={shown} />
        </button>
      )}
      <PickChip
        type="date"
        name={name}
        label="Other day"
        value={day}
        min={today}
        max={last}
        isPressed={r(() => day.value > tomorrow)}
        onpick={picked => pick(picked && picked >= today ? picked : today)}
      >
        {() => day.value > tomorrow ? <DayName day={day.value} /> : "Other day"}
      </PickChip>
    </div></div>
  )
}

/** When an occurrence is: "Today 2:10 – 3:30 PM", "Thu 2:10 – 3:30 PM" */
export const When = ({ start, end }: Pick<Occurrence, "start" | "end">) =>
  <><DayName day={localDay(start)} /> <ClockRange from={new Date(start)} to={new Date(end)} /></>

/**
 * An occurrence's hours as a row's time column says them: "2:10" over "– 3:30 PM", or its start alone where it's told
 * no end
 */
export const Span = ({ start, end }: Pick<Occurrence, "start" | "end">) =>
  <><ClockTime at={new Date(start)} />{end > start && <small>– <ClockTime at={new Date(end)} /></small>}</>

/** A place by its name: the gazetteer's, else a laundry or dining building's */
export const placeNamed = (name: string | undefined) =>
  placeOf(state.gazetteer.peek(), name) ?? state.buildings.peek().find(building => building.name === name)

/** What a place's page may be of, by its name: a place of the map's, else a town the buses go to (MAP-13) */
export const placeOrTown = (name: string | undefined) =>
  placeNamed(name) ?? townOf(name)

/** Where a page is, marked on the map while it's shown: a place, by name, and when, as an occurrence there begins */
export const focusOn = (page: Page, name: string | undefined, at?: number) => {
  const place = placeOrTown(name)
  // A map label is text the map draws, not elements, so its time is formatted here
  state.focusAt(page, place && { place, label: at === undefined ? place.name : `${place.name} · ${clockOf(at)}` })
}

/**
 * Directions, from where you are: for a visit, there by its time less its offset, or to a place, leaving now; and
 * their page shown, from which Back returns to the page
 */
export const directions = (to: Visit | Place | undefined, what: string) => {
  if (!to || !state.planTo(to)) {
    notice.value = `${what} is nowhere the map knows.`
    return
  }
  capture("visit_planned")
  state.go({ kind: "directions" })
}

/** The system's share sheet with a page's link, the page shown's unless another's given, or the link copied where there's none */
export const share = (title: string, page = state.page.peek()) => {
  const url = location.origin + urlOf(page)
  ;(navigator.share?.({ title, url }) ?? navigator.clipboard?.writeText(url).then(() => notice.value = "Link copied."))?.catch(() => {})
}

/**
 * A page's head, whose title is the page's heading while the map's own is hidden, and where the keyboard's focus starts
 * as the page opens (index.tsx): its name, which a Back to it says, short where the title's long, over what kind of
 * thing it is where the title alone doesn't say. The clubs' is a
 * poster in sky, with what it gathers under its name, the one page in the sheet that is
 */
export const Head = ({ kind, title, name, poster }: { kind?: BruhChild, title: string, name?: string, poster?: BruhChild }) => {
  state.name.value = name ?? title
  return (
    <header class={poster ? "view-head poster sky" : "view-head"}>
      {kind && <p class="view-kind">{kind}</p>}
      <h1 tabindex="-1">{title}</h1>
      {poster && <p class="poster-label">{poster}</p>}
    </header>
  )
}

/** A row of a page's list: when, what and where, and how it stands, which a tap opens, and beside it what else it offers */
export const Row = ({ time, what, sub, standing, onclick, aside, class: className }: { time?: BruhChild, what: BruhChild, sub?: BruhChild, standing?: BruhChild, onclick?: () => void, aside?: BruhChild, class?: string | Read<string | undefined> }) => {
  const Tag = onclick ? "button" : "div"
  return <li class={className}>
    <Tag class="row" {...onclick && { type: "button" as const, onclick }}>
      {time !== undefined && <span class="row-time">{time}</span>}
      <span class="row-what">
        <strong class="truncate">{what}</strong>
        {sub && <span class="muted truncate">{sub}</span>}
      </span>
      {standing && <span class="row-state">{standing}</span>}
    </Tag>
    {aside}
  </li>
}

/** A labelled line of a page: what it is, and its value or where it goes */
export const Line = ({ label, children }: { label: BruhChild, children?: BruhChild }) =>
  <div class="line">
    <span>{label}</span>
    <span class="line-value">{children}</span>
  </div>

/** A link within a page to another page */
export const Go = ({ to, children }: { to: Page, children?: BruhChild }) =>
  <button type="button" class="go" onclick={() => state.go(to)}>{children}</button>

/**
 * A line that is a link on, to a page, an address, or whatever a tap does, named by what it leads to: "Parking ›".
 * Another site's opens beside the map; the site's own pages and a number to call, tel:, take its place
 */
export const LinkLine = ({ to, href, onclick, children }: { to?: Page, href?: string, onclick?: () => void, children?: BruhChild }) =>
  href !== undefined
    ? <a class="line link-line" href={href} {.../^https?:/.test(href) ? { target: "_blank", rel: "noopener" } : {}}><span>{children}</span><span>›</span></a>
    : <button type="button" class="line link-line" onclick={onclick ?? (() => state.go(to!))}><span>{children}</span><span>›</span></button>

/** The room alone, "N343", where a page has already said the building, or all of what isn't a room: "On-line course" */
export const roomOf = (where: string) =>
  roomParts(where)?.room ?? where

/** The person a section's instructor is, by the id people are kept by */
const personPage = ({ name, mail }: { name: string, mail?: string }): Page =>
  ({ kind: "person", id: mail ?? name })

/**
 * A section's credits as the registrar gives them, "4.0" as "4 credits"; a range, "1.0-4.0", as its own words, as
 * its count isn't one number to say the plural of
 */
const Credits = ({ credits }: { credits: string }) =>
  /^\d+(\.\d+)?$/.test(credits) ? <Counted value={+credits} one="credit" other="credits" /> : <>{credits.replace(/\.0\b/g, "")} credits</>

/** A section's page */
export const sectionPage = (term: Pick<Term, "code">, section: Pick<Section, "crn">): Page =>
  ({ kind: "section", term: term.code, crn: section.crn })

/** A meeting's weekdays, as a pattern says them: "Tue Thu" */
const Days = ({ days }: { days: string }) =>
  <Weekdays days={daysOf(days)} style="narrow" />

/**
 * A section's weekly patterns as its time column says them: "Tue Thu" over "2:10 – 3:30 PM", or where it has none, its
 * first meeting of one day by its date
 */
const Pattern = ({ section }: { section: Section }) => {
  const [first] = patternsOf(section)
  const [once] = oneOffsOf(section)
  return first ? <><Days days={first.days} /><small><Hours {...first} /></small></> :
    once       ? <><Day of={once.from} month="short" day="numeric" /><small><Hours {...once} /></small></> :
                 <>Arranged</>
}

/**
 * Where a section meets, its first room, then any other in words, its building too where it's another's: "Kingsbury
 * N343 · Fri in N113", "Horton 210 · Tue Thu in Kingsbury S320"
 */
const Where = ({ section }: { section: Section }) => {
  const [first, ...rest] = patternsOf(section)
  return first
    ? <>{first.where}{rest.filter(({ where }) => where !== first.where).map(({ days, where }) => <> · <Days days={days} /> in {whereAfter(where, first.where)}</>)}</>
    : <>{oneOffsOf(section)[0]?.where ?? section.meetings[0]?.where ?? ""}</>
}

/** That the courses are loading, or couldn't, which they're tried again for, online or not, as it changes */
const coursesStanding = () =>
  state.coursesFailed.value ? notLoaded(["the courses"]) : "Loading courses…"

export const CoursesLoading = () =>
  <p class="muted">{coursesStanding}</p>

/**
 * A page with nothing of its own to show, as what it's of is gone, was never there, or hasn't loaded: headed by what
 * its link says it's of, so it's never without a heading, over why
 */
export const Missing = ({ what, why = "Not in the terms notunh has now." }: { what: string, why?: BruhChild }) =>
  <>
    <Head title={what} />
    <p class="muted">{why}</p>
  </>

/** The courses, once loaded, to show a page of, which is headed by what its link says it's of until then */
export const withCourses = (what: string, show: (courses: Courses) => BruhChild) =>
  () => state.courses.value ? show(state.courses.value) : <Missing what={what} why={coursesStanding} />

/** Where to go, how long it takes from here, and when to leave to be there in time, as a page's facts say */
export const Facts = ({ where, place, visit, extra }: { where: string, place?: string, visit?: Visit, extra?: string }) =>
  () => {
    const walk = walkTo(placeNamed(place))
    const leave = visit && leaveFor(placeNamed(place), thereBy(visit))
    return (
      <p class="view-facts">
        <strong>{where}</strong>
        {extra && ` · ${extra}`}
        {walk !== undefined && <> · <Minutes value={minutes(walk)} /> walk</>}
        {leave !== undefined && leave > nowMs() && <> · leave by <ClockTime at={new Date(leave)} /></>}
      </p>
    )
  }

/** A class's place on the map, from the meeting, or else the section's first placed meeting */
const placeOfSection = (section: Section, event?: CourseEvent) =>
  event?.place ?? section.meetings.find(({ place }) => place)?.place

/** What a course needs and unlocks, the unlocks as links to their pages, while the prerequisites load */
const Needs = ({ code }: { code: string }) =>
  () => {
    const prereqs = state.prereqs.value
    if (!prereqs)
      return <Line label="Needs · Unlocks"><span class="muted">…</span></Line>
    const { needs, unlocks } = reqsOf(prereqs, code)
    return (
      <Line label="Needs · Unlocks">
        <span>
          <span class="muted">{needs || "None listed"}</span>
          {unlocks.length > 0 && <> · {unlocks.map((unlocked, i) => <>{i > 0 && ", "}<Go to={{ kind: "course", code: unlocked }}>{unlocked}</Go></>)}</>}
        </span>
      </Line>
    )
  }

/** When the registrar's data was read, and what else a page's foot says */
export const Source = ({ term, extra }: { term: Pick<Term, "fetched">, extra?: BruhChild }) =>
  <p class="view-foot muted">UNH Time &amp; Room, fetched <Day of={localDay(term.fetched)} month="short" day="numeric" />{extra}</p>

/** What a list of a room's classes leaves unsaid, as the registrar schedules classes alone */
export const CLASSES_ONLY = " · classes only; a room with none may still be booked"

/** A room of a final, which opens the room's page where the map knows its building */
const FinalRoom = ({ room }: { room: Room }) =>
  room.place ? <Go to={{ kind: "room", where: room.where }}>{room.where}</Go> : <>{room.where}</>

/**
 * A section's final, each sitting, once this device is told it: its day, its time, and its room, or the rooms a
 * common exam is in, one of which is yours. While the term's finals are still to come, a device the Worker says isn't
 * verified is told how to see it, and a verified one that the term's finals aren't published yet, or couldn't be had
 */
const SectionFinal = ({ term, section, finals }: { term: Term, section: Section, finals?: [string, string] }) =>
  () => {
    const sittings = state.finalsOfSection(term, section)
    if (sittings.length)
      return sittings.map(final => {
        const { start, end } = eventOfFinal(term, section, final)
        return (
          <Line label={sittings.length > 1 ? "Final, in part" : "Final"}>
            <span><Day of={final.day} weekday="short" month="short" day="numeric" /> · <ClockRange from={new Date(start)} to={new Date(end)} /></span>
            <span class="muted">{final.rooms.length > 1
              ? <>One of <List type="disjunction" items={final.rooms.map(room => <FinalRoom room={room} />)} /></>
              : <FinalRoom room={final.rooms[0]} />}</span>
          </Line>
        )
      })
    // Only while the term's finals are still to come, so never for a term without them, as J-Term is
    if (!meets(section) || !finals || localDay(nowMs()) > finals[1])
      return null
    const missing = state.finalsMissing(term)
    return (
      verified.value === null ? <Line label="Final"><span class="muted">Verify your UNH email in <Go to={{ kind: "you" }}>You</Go> for its time and room</span></Line> :
      missing === "unpublished" ? <Line label="Final"><span class="muted">Not published yet · finals <DayRange from={finals[0]} to={finals[1]} /></span></Line> :
      missing === "failed" ? <Line label="Final"><span class="muted">Couldn't load its time and room</span></Line> :
      null
    )
  }

const SectionView = ({ courses, term, section }: { courses: Courses, term: Term, section: Section }) => {
  const key = keyOf(term.code, section.crn)
  const found = { term, section }
  /**
   * The meeting under way, else the next, which is what Directions and Remind are for; once there are none, its final
   * still to come, where this device is told it
   */
  const next = r(() => {
    const { current, next } = standing(term, section, courses.calendar, nowMs())
    return current ?? next ?? state.finalsOfSection(term, section).map(final => eventOfFinal(term, section, final)).find(({ end }) => end > nowMs())
  })
  const isFinal = r(() => next.value?.key === "final")
  const nextId = r(() => next.value?.id)
  const saved = r(() => isSaved(state.savedKeys.value, found))
  const finals = courses.calendar.terms[term.code]?.finals
  const place = placeOfSection(section)
  return (
    <>
      <Head
        kind={<><Go to={{ kind: "course", code: courseOf(section) }}>{codeOf(section)}</Go> · {KINDS[section.kind] ?? section.kind} · <Credits credits={section.credits} /> · {term.name}</>}
        title={section.title}
        name={codeOf(section)}
      />
      {() => {
        void nextId.value
        const event = next.peek()
        focusOn(sectionPage(term, section), event?.place ?? place, event?.start)
        if (!event)
          return <p class="muted">No more meetings this term.</p>
        const visit = visitOf(event)
        return (
          <div>
            <p class="view-label">{event.start <= nowMs() ? "Now" : event.key === "final" ? "Final" : localDay(nowMs()) < meetingSpan(section).from ? "First class" : "Next"}</p>
            <p class="view-when"><When {...event} /></p>
            <Facts where={event.where} place={event.place} visit={visit} />
          </div>
        )
      }}
      {() => next.value?.place && <div class="view-actions">
        <button type="button" class="button primary" onclick={() => directions(next.peek() && visitOf(next.peek()!), codeOf(section))}>Directions</button>
      </div>}
      <div class="view-actions">
        {() => {
          void nextId.value
          const visit = !isFinal.peek() && next.peek() && visitOf(next.peek()!)
          // For this class, every meeting from the next on, or that one (src/reminders/queue.mts), saved or not
          return visit && <RemindClass visit={visit} section={key} code={courseOf(section)} />
        }}
        <button type="button" class="button" aria-pressed={r(() => saved.value ? "true" : "false")} onclick={() => saved.peek() ? state.unsave(found) : state.save(found)}>
          {r(() => saved.value ? "Saved" : "Save")}
        </button>
        <button type="button" class="button" onclick={() => share(codeOf(section))}>Share</button>
      </div>
      <div class="lines">
        <Line label="Weekly">
          {patternsOf(section).map(meeting => <span class="muted"><Days days={meeting.days} /> <Hours {...meeting} /> · {meeting.place === place ? roomOf(meeting.where) : meeting.where}</span>)}
          <span class="muted">to <Day of={section.to} month="short" day="numeric" /></span>
        </Line>
        {oneOffsOf(section).length > 0 &&
          <Line label="Once">
            {oneOffsOf(section).map(meeting => <span class="muted"><Day of={meeting.from} weekday="short" month="short" day="numeric" /> <Hours {...meeting} /> · {meeting.place === place ? roomOf(meeting.where) : meeting.where}</span>)}
          </Line>}
        <SectionFinal term={term} section={section} finals={finals} />
        {section.instructors.map(instructor =>
          <Line label="Instructor">
            <Go to={personPage(instructor)}>{instructor.name} ›</Go>
            <a class="go" href={rmpUrl(instructor.name)} target="_blank" rel="noopener">RateMyProfessors ›</a>
          </Line>
        )}
        {meets(section) && <CalendarLine path={calendarPath("section", term.code, section.crn)} subscribe={calendarPath("section", term.code, section.crn)} />}
        <Needs code={courseOf(section)} />
        <Line label="Seats, restrictions"><a class="go" href={registrarUrl(term.code, section.crn)} target="_blank" rel="noopener">Course Search ›</a></Line>
        {place && <LinkLine to={{ kind: "place", name: place }}>{place}</LinkLine>}
        {() => {
          void nextId.value
          const visit = next.peek() && visitOf(next.peek()!)
          return visit && <LinkLine to={parkingFor(visit)}>Parking</LinkLine>
        }}
      </div>
      <Source term={term} extra={<> · CRN {section.crn}{finals && <> · finals <DayRange from={finals[0]} to={finals[1]} /></>}</>} />
    </>
  )
}

const PersonView = ({ courses, person }: { courses: Courses, person: Person }) => {
  const teaching = r(() => nextTeaching(person, courses.calendar, nowMs()))
  const nextId = r(() => teaching.value.next?.id)
  const codes = [...new Set(person.teaching.map(({ section }) => courseOf(section)))]
  return (
    <>
      <Head kind={<>Instructor · <List type="unit" items={codes} /></>} title={person.name} />
      {() => {
        void nextId.value
        const { current, next } = teaching.peek()
        focusOn({ kind: "person", id: person.id }, next?.place ?? current?.place, next?.start)
        return (
          <div>
            {current && <p class="muted">Now: {courseOf(current.section)} in {current.where}, till <ClockTime at={new Date(current.end)} /></p>}
            <p class="view-label">Next</p>
            {next
              ? <NextClass next={next} />
              : <p class="muted">No more classes scheduled this term.</p>}
          </div>
        )
      }}
      <Week person={person} courses={courses} />
      <div class="lines">
        <LinkLine href={rmpUrl(person.name)}>RateMyProfessors</LinkLine>
        {person.mail && <LinkLine onclick={() => location.href = mailto(person.mail!)}>Email</LinkLine>}
      </div>
      {courses.terms.length > 0 && <Source term={courses.terms[0]} extra=" · scheduled teaching only" />}
    </>
  )
}

/**
 * What a page offers for the visit it leads with: Directions with when to leave to be there at its start, then Remind
 * me and whatever else goes beside it
 */
const VisitActions = ({ visit, what, remind, children }: { visit: Visit, what: string, remind: BruhChild, children?: BruhChild }) =>
  <>
    <div class="view-actions">
      <button type="button" class="button primary" onclick={() => directions(visit, what)}>
        Directions{() => {
          const leave = leaveFor(placeNamed(visit.destination.place), thereBy(visit))
          return leave !== undefined && leave > nowMs() && <> · leave <ClockTime at={new Date(leave)} /></>
        }}
      </button>
    </div>
    <div class="view-actions">
      {remind}
      {children}
    </div>
  </>

/** A person's next class: when, where, and what to do about getting there, a reminder for every meeting of it among it */
const NextClass = ({ next }: { next: CourseEvent & { section: Section } }) => {
  const visit = visitOf(next)
  const minutesAway = Math.round((next.start - nowMs()) / 60_000)
  return (
    <>
      {/* bruh has no relative time element: "in" is said here, and the minutes are its number's */}
      <p class="view-when"><When {...next} />{minutesAway < 60 && <span class="muted"> · in <Minutes value={Math.max(1, minutesAway)} /></span>}</p>
      <Facts where={next.where} place={next.place} extra={codeOf(next.section)} />
      {visit && <VisitActions visit={visit} what={codeOf(next.section)} remind={<RemindClass visit={visit} section={keyOf(next.term, next.crn)} code={courseOf(next.section)} />} />}
    </>
  )
}

/** Every class a person is scheduled to teach in the coming week, and their sections that don't meet in it */
const Week = ({ person, courses }: { person: Person, courses: Courses }) =>
  () => {
    const live = person.teaching.filter(({ term }) => courses.terms.includes(term))
    const week = datedFrom(live, courses.calendar, nowMs())
    const quiet = live.filter(({ section }) => !week.some(dated => dated.section === section))
    return (
      <>
        <h2 class="eyebrow">This week</h2>
        {week.length
          ? <ul class="rows">{week.map(dated => <ClassRow dated={dated} />)}</ul>
          : <p class="muted">No classes scheduled this week.</p>}
        {quiet.length > 0 && <>
          <h2 class="eyebrow">Also teaching</h2>
          <ul class="rows">{quiet.map(({ term, section }) => <SectionRow term={term} section={section} />)}</ul>
        </>}
      </>
    )
  }

/** A dated class as a row: its day and time, its section, and its room, said to differ where it isn't the usual */
const ClassRow =({ dated: { event, term, section } }: { dated: Dated }) => {
  const usual = patternsOf(section)[0]?.where
  return (
    <Row
      time={<><DayName day={localDay(event.start)} /><small><ClockRange from={new Date(event.start)} to={new Date(event.end)} /></small></>}
      what={codeOf(section)}
      sub={event.where === usual ? event.where : `${event.where} · different room`}
      onclick={() => state.go(sectionPage(term, section))}
    />
  )
}

/** A final's rooms as a row says them: its room, or how many a common exam's one of */
export const FinalWhere = ({ final }: { final: { rooms: readonly Room[] } }) =>
  final.rooms.length > 1 ? <>One of <Counted value={final.rooms.length} one="room" other="rooms" /></> : <>{final.rooms[0]?.where}</>

/** One of your finals as a row: its day and time, its section, its room, and whether it clashes with another */
export const FinalRow = ({ yours: { term, section, final, event, clashes } }: { yours: YourFinal }) =>
  <Row
    class="final"
    time={<><DayName day={final.day} /><small><ClockRange from={new Date(event.start)} to={new Date(event.end)} /></small></>}
    what={`${codeOf(section)} · Final`}
    sub={<FinalWhere final={final} />}
    standing={clashes ? <strong class="clash">Clash</strong> : undefined}
    onclick={() => state.go(sectionPage(term, section))}
  />

/**
 * A section as a row: its weekly pattern, its code and title, where it meets and who teaches it, and its CRN, and the
 * term it's of while that's still to begin, unless what it's listed under says so
 */
export const SectionRow = ({ term, section, aside, class: className, isTermSaid = false }: { term: Term, section: Section, aside?: BruhChild, class?: Read<string | undefined>, isTermSaid?: boolean }) =>
  <Row
    class={className}
    aside={aside}
    time={<Pattern section={section} />}
    what={`${codeOf(section)} · ${section.title}`}
    sub={<>{() => !isTermSaid && term.from > currentDay.value && <>{term.name} ·{"\u00a0"}</>}<Where section={section} />{section.instructors.length > 0 && <>{"\u00a0· "}<List items={section.instructors.map(({ name }) => name)} /></>}</>}
    standing={section.crn}
    onclick={() => state.go(sectionPage(term, section))}
  />

/** A term's sections of a course, or that it isn't offered, which a term to come leaves unsaid */
const Offered = ({ term, code, isLater }: { term: Term, code: string, isLater?: boolean }) => {
  const sections = term.sections.filter(section => courseOf(section) === code)
  return (!isLater || sections.length > 0) && (
    <>
      <h2 class="eyebrow">{term.name}</h2>
      {sections.length
        ? <ul class="rows">{sections.map(section => <SectionRow term={term} section={section} isTermSaid />)}</ul>
        : <p class="muted">Not offered.</p>}
    </>
  )
}

/** A course's page: what it needs and unlocks, and its sections in each live term, then in the terms to come as they load */
const CourseView = ({ courses, code }: { courses: Courses, code: string }) => {
  state.wantLater()
  /** Its title, from whichever term offers it, a term to come's once that loads */
  const titled = (terms: readonly Term[]) =>
    terms.flatMap(term => term.sections).find(section => courseOf(section) === code)?.title
  return (
    <>
      {() => {
        const title = titled(courses.terms) ?? titled(state.later.value ?? [])
        return <Head title={title ? `${code} · ${title}` : code} name={code} />
      }}
      <div class="lines">
        <Needs code={code} />
        <ProgramsLine code={code} />
      </div>
      {() => !courses.terms.length && state.coursesFailed.value && <CoursesLoading />}
      {courses.terms.map(term => <Offered term={term} code={code} />)}
      {() => state.later.value?.map(term => <Offered term={term} code={code} isLater />) ?? (state.laterTerms.value.length > 0 && <p class="muted">Loading <List items={state.laterTerms.value.map(({ name }) => name)} />…</p>)}
      {courses.terms.length > 0 && <Source term={courses.terms[0]} />}
    </>
  )
}

/**
 * An event as a row: when, its day too where it isn't on the day the row's under, or that its time's still to pick,
 * what, and where, which opens its page; washed in gold while it's yours, with a star that saves this one session,
 * but on a person's own event, which is gone to instead
 */
export const EventRow = ({ event, day = localDay(nowMs()), standing, muted }: { event: Event | Pin, day?: string, standing?: BruhChild, muted?: boolean }) =>
  <Row
    class={r(() => [muted && "practice", state.yours(event) && "yours"].filter(Boolean).join(" ") || undefined)}
    aside={event.source !== "pin" && <SaveStar event={event} />}
    time={
      isUnset(event)               ? "To pick" :
      localDay(event.start) === day ? <Span {...event} /> :
                                      <><DayName day={localDay(event.start)} /><small><ClockTime at={new Date(event.start)} /></small></>
    }
    what={event.title}
    sub={event.left === undefined ? whereOf(event) : <>{whereOf(event)} · <Counted value={event.left} one="spot left" other="spots left" /></>}
    standing={standing}
    onclick={() => state.go({ kind: "event", id: event.id })}
  />

const weekdayFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: TIME_ZONE })

/** What a save says for a few seconds, with the activity it offers to follow: "Saved Tuesday", Follow Yin Yoga */
const savedNotice = r<{ day: string, follow?: { key: string, name: string } }>()
let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** The save's notice, at the sheet's foot */
export const Toast = () =>
  <div class="toast-slot" aria-live="polite">
    {() => {
      const notice = savedNotice.value
      if (!notice)
        return
      const follow = notice.follow
      return <p class="toast" role="status">
        <span>Saved {notice.day}</span>
        {follow && <button type="button" class="go" onclick={() => {
          state.setFollowed(follow.key, true)
          savedNotice.value = undefined
        }}>Follow {follow.name}</button>}
      </p>
    }}
  </div>

/** Saves one session, or takes the save back, never its activity, which the notice offers to follow */
const saveSession = (event: Event, on: boolean) => {
  state.setSaved(event, on)
  capture(on ? "event_saved" : "event_unsaved")
  clearTimeout(noticeTimer)
  const activity = on && state.activityOf(event)
  savedNotice.value = on ? {
    day: weekdayFormat.format(event.start),
    follow: activity && !state.isFollowing(activity.key) ? activity : undefined
  } : undefined
  if (on)
    noticeTimer = setTimeout(() => savedNotice.value = undefined, 6000)
}

const SaveStar = ({ event }: { event: Event }) =>
  <button
    type="button"
    class="star"
    aria-label={`Save ${event.title} on ${weekdayFormat.format(event.start)} at ${clockText(event.start)}`}
    aria-pressed={r(() => state.isSessionSaved(event) ? "true" : "false")}
    onclick={() => saveSession(event, !state.isSessionSaved(event))}
  >
    <Icon name="star" />
  </button>

/** How many spots are left of one to sign up for, and till when: "8 spots left · sign up by Sat, Oct 31" */
const SpotsLeft = ({ event }: { event: Event }) =>
  <>
    <Counted value={event.left!} one="spot left" other="spots left" />
    {event.closes !== undefined && <> · sign up by <Day of={localDay(event.closes - 1)} weekday="short" month="short" day="numeric" /></>}
  </>

const FOLDED: Record<FoldKind, string> = { club: "Club meetings", rec: "Campus Rec classes", practice: "Practices" }

/** The gathered lines left open, by kind and day, so one stays open as the list's made again, and on coming Back to it */
const openFolds = new Set<string>()

/** What recurs on a day as one line that opens to show each: "Club meetings · 25 today" over "Next: Hillel meeting · MUB 120" */
const FoldRow = ({ fold: { fold, events, next }, day = localDay(nowMs()) }: { fold: Fold<Event | Pin>, day?: string }) => {
  const now = nowMs()
  const id = `${location.pathname}:${day}:${fold}:${events[0].start <= now ? "now" : "later"}`
  const isToday = day === localDay(now)
  // Told by one under way, as a fold of what's on now is, it says so, not that it's next
  const isOn = next.start <= now
  const details: HTMLDetailsElement =
    <details open={openFolds.has(id)} ontoggle={() => details.open ? openFolds.add(id) : openFolds.delete(id)}>
      <summary class="row">
        <span class="row-time">{localDay(next.start) === day || !day ? <ClockTime at={new Date(next.start)} /> : <DayName day={localDay(next.start)} />}<small>{isOn ? "on" : "next"}</small></span>
        <span class="row-what">
          <strong class="truncate">{FOLDED[fold]} · <Count value={events.length} />{isToday && " today"}</strong>
          <span class="muted truncate">{isOn ? "On" : "Next"}: {next.title}{next.where && ` · ${next.where}`}</span>
        </span>
        <span class="row-state">›</span>
      </summary>
      <ul class="rows">{events.map(event => <EventRow event={event} day={day} muted={fold === "practice"} />)}</ul>
    </details>
  return <li class={`fold fold-${fold}`}>{details}</li>
}

/** Something else at a time a list of events takes in among its rows: its key, kept by, and its row, made once */
export type Also = { start: number, key: unknown, row: () => BruhChild }

/**
 * A list's events as folded in src/social/series.mts, the same in every list: one-offs and what's yours as rows, at
 * most `rows` of the one-offs, then each kind of what recurs as one line, the sooner next first, or in a list with
 * no cap, a kind with one event as a row among the rest by its time. What else is yours at a time, as a saved class is
 * on the home, is given as rows of its own and takes its place among them by when. Drawn again as the clock and the
 * lists move, each row kept by what it shows (`keeping`), so it stays where it is, focused or not, while the rest move
 * around it; `standing` is drawn anew on each row
 */
export const EventLines = ({ events, day, standing, rows: most, also = [] }: { events: MaybeReactive<readonly (Event | Pin)[]>, day?: string, standing?: () => BruhChild, rows?: number, also?: MaybeReactive<readonly Also[]> }) => {
  const keep = keeping<unknown>()
  return () => keep(row => {
    const now = nowMs()
    const keys = state.recurringKeys.value
    const { rows, folds } = folded(isReactive(events) ? events.value : events, key => keys.has(key), state.yours, now)
    // What's yours is never what the cap leaves out
    const kept = [...rows.filter(state.yours), ...rows.filter(event => !state.yours(event)).slice(0, most)]
    // A fold of one is a row, which in a list told whole, as a day of the week is, takes its place by its time
    const lone = most === undefined ? folds.filter(({ events }) => events.length === 1) : []
    const rest = folds.filter(fold => !lone.includes(fold))
    const lineOf = ({ fold, events, next }: Fold<Event | Pin>) => events.length === 1
      ? row(keyFrom(fold, next), () => <EventRow event={next} day={day} muted={fold === "practice"} />)
      : row(keyFrom(fold, next.start <= now, next, ...events), () => <FoldRow fold={{ fold, events, next }} day={day} />)
    return [
      ...[
        ...kept.map(event => ({ start: event.start, row: row(event, () => <EventRow event={event} day={day} standing={isPractice(event) ? undefined : standing} />) })),
        ...lone.map(fold => ({ start: fold.next.start, row: lineOf(fold) })),
        ...(isReactive(also) ? also.value : also).map(({ start, key, row: make }) => ({ start, row: row(key, make) }))
      ]
        .sort((a, b) => a.start - b.start)
        .map(({ row }) => row),
      ...rest.map(lineOf)
    ]
  })
}

/** How many events search lists */
const FOUND = 5

/**
 * The events still to come found by what's typed, by title, or by title and place together, a typo or an apostrophe
 * aside (src/places/search.mts), soonest first, but a series' sessions, which Clubs & activities tells once
 */
export const eventsFound = (typed: string) => {
  if (typed.trim().length < 2)
    return []
  const now = nowMs()
  const keys = state.recurringKeys.value
  const events = [...new Map([...state.events.value.events, ...state.pins.value].map(event => [event.id, event])).values()]
    .filter(event => event.end + LINGER > now && !keys.has(seriesOf(event)?.key ?? ""))
  return findByName(events, event => [event.title, `${event.title} ${event.place ?? ""} ${event.where}`], typed)
    .sort((a, b) => a.start - b.start)
    .slice(0, FOUND)
}

/** Search's events, as found */
export const EventResults = ({ query }: { query: Read<string> }) =>
  () => {
    const found = eventsFound(query.value)
    return found.length > 0 && <Group label="Events">{found.map(event => <EventRow event={event} />)}</Group>
  }

/** The dining hall a place is, by name, with its hours, where the menus know it */
const hallOf = (name: string) => {
  const menus = state.menus.value
  const hall = menus.halls.find(hall => hall.name === name)
  const hours = hall && menus.hours[hall.id]
  return hours && { hall, hours }
}

/**
 * A dining hall's standing now, as Campus has it and in dining's words: "open until 8:00 PM", "opens tomorrow 7:15 AM",
 * "closed", or, where its hours today aren't known, that no menu is posted
 */
const HallHours = ({ name }: { name: string }) =>
  () => {
    if (!hallOf(name))
      return null
    const standing = state.hallsNow.value.find(hall => hall.name === name)?.standing
    return (
      !standing       ? <>no menu posted today</> :
      standing.isOpen ? <>open until <WallClock at={standing.closes} /></> :
      standing.opens  ? <>opens <Opens at={standing.opens} from={localDay(nowMs())} /></> :
                        <>closed</>
    )
  }

/** The places inside a building, as its offices and cafés, each opening its own page */
const Inside = ({ name }: { name: string }) => {
  const building = gazetteerPlaceOf(state.gazetteer.peek(), name)
  const inside = building ? placesIn(state.gazetteer.peek(), building) : []
  return inside.length > 0 && <>
    <h2 class="eyebrow">Inside</h2>
    <ul class="rows">{inside.map(place => <Row what={place.name} standing="›" onclick={() => state.go({ kind: "place", name: place.name })} />)}</ul>
  </>
}

/** How far a stop may be to count as a place's own */
const NEARBY_M = 400

/** The stop nearest a place that buses pick up at, and its next departures in brief, which opens the stop */
const NearestStop = ({ place }: { place: Place }) =>
  () => {
    const feed = state.feed.value
    const boardable = boardableStops(feed)
    const nearest = feed.stops
      .map((stop, index) => ({ stop, index, meters: distance(place, stop) }))
      .filter(({ index, meters }) => boardable.has(index) && meters <= NEARBY_M)
      .sort((a, b) => a.meters - b.meters)[0]
    if (!nearest)
      return null
    const departures = departuresFrom(nearest.index)
    return (
      <>
        <h2 class="eyebrow">Nearby</h2>
        <ul class="rows">
          <Row
            what={nearest.stop.name}
            sub={() => departures.value.length
              ? <span class="nearby-buses">{departures.value.slice(0, 3).map(({ route, shown, wait }) => <span><RouteBadge route={route} /> {shown[0] ? <Soon time={shown[0].time} /> : wait && <>every <Minutes value={minutes(wait.headway)} /></>}</span>)}</span>
              : "No buses in the next few hours"}
            standing={<><Minutes value={minutes(walkSeconds(nearest.meters))} /> walk</>}
            onclick={() => state.go({ kind: "stop", id: nearest.stop.id })}
          />
        </ul>
      </>
    )
  }

/** A chapter's letters and whether it's a fraternity or sorority, as its page's head says over its name */
export const ChapterKind = ({ chapter }: { chapter: Chapter }) =>
  <><span lang="el">{chapter.letters}</span> · {chapter.kind === "fraternity" ? "Fraternity" : "Sorority"}</>

/** A chapter's own facts: its house's address, its chapter, and its council */
const ChapterFacts = ({ chapter }: { chapter: Chapter }) =>
  <p class="view-facts">
    <List type="unit" items={[
      ...chapter.house ? [chapter.house.address] : [],
      ...chapter.designation ? [`${chapter.designation} chapter`] : [],
      chapter.council
    ]} />
  </p>

/**
 * A place's page: its facts, a building's when it was built among them, Directions, a dining hall's meal or a
 * residence hall's laundry (Campus.tsx), a building's photos, verdict and rating, what's on there today and this week,
 * with a new event as the last row, the stop beside it, the classes under way, a building's facts, parking, and who
 * took the photos. Remind me, beside Directions, asks in its sheet when to be there by
 */
const PlaceView = ({ name }: { name: string }) => {
  const place = placeOrTown(name)
  if (!place)
    return <Missing what={name} why="Nowhere the map knows." />
  // A link typed in another case or by another name ("/map/place/MUB") is the place's own, once this view is done
  if (place.name !== name) {
    queueMicrotask(() => state.amend({ kind: "place", name: place.name }))
    return null
  }
  focusOn({ kind: "place", name }, name)
  // A town is somewhere to go and nothing more: no events, classes, or parking of UNH's are there to say
  const isTown = !placeNamed(name)
  const actions =
    <div class="view-actions">
      <button type="button" class="button primary" onclick={() => directions(place, name)}>Directions</button>
      {!isTown && <RemindPlace name={name} />}
      <button type="button" class="button" onclick={() => share(name)}>Share</button>
    </div>
  if (isTown)
    return <><Head title={name} />{actions}<NearestStop place={place} /></>
  const chapter = chapterNamed(name)
  const profile = profileNamed(state.profiles.peek(), name)
  const standing = profile && statusText(profile)
  // Its events today and this week, each list drawn again only as what's in it changes, its rows kept (EventLines), so
  // neither the clock nor the pins arriving makes the week anew under a tap
  const here = r(() => state.todayList.value.filter(event => event.place === name), { isEqual: isSameList })
  const isHere = r(() => here.value.length > 0)
  const week = r(() => upcoming(state.events.value.events.filter(event => event.place === name), nowMs(), WEEK).flatMap(({ events }) => events), { isEqual: isSameList })
  return (
    <>
      <Head kind={chapter ? <ChapterKind chapter={chapter} /> : profile && CATEGORIES[profile.category]} title={name} />
      {chapter && <ChapterFacts chapter={chapter} />}
      {() => {
        const walk = walkTo(place)
        const hall = hallOf(name)
        const items: BruhChild[] = [...profile ? eraParts(profile) : hall ? ["Dining hall"] : [], ...walk !== undefined ? [<><Minutes value={minutes(walk)} /> walk</>] : [], ...hall ? [<HallHours name={name} />] : []]
        // Joined as text rather than by a list element, which fills in a tick later and would reflow the page under a scroll restored
        return items.length > 0 && <p class="view-facts">{items.flatMap((item, i) => i ? [" · ", item] : [item])}</p>
      }}
      {standing && <p class="view-facts">{standing}</p>}
      {actions}
      <PlaceGlance name={name} />
      {profile && profile.photos.length > 0 && <Photos name={name} photos={profile.photos} />}
      {profile && <Rating profile={profile} ranked={state.profiles.peek().ranked} />}
      {() => isHere.value && <>
        <h2 class="eyebrow">Here today</h2>
        <ul class="rows"><EventLines events={here} /></ul>
      </>}
      <h2 class="eyebrow">This week</h2>
      <ul class="rows">
        <EventLines events={week} day="" />
        <NewEvent place={name} />
      </ul>
      <SeriesHere name={name} />
      <Inside name={name} />
      <NearestStop place={place} />
      <SpacesHere name={name} />
      <ScheduledNow name={name} />
      {profile && <About profile={profile} />}
      <div class="lines">
        {profile?.more.map(({ label, url }) => <LinkLine href={url}>{label}</LinkLine>)}
        {servicesAt(name).map(({ label, url }) => <LinkLine href={url}>{label}</LinkLine>)}
        {chapter && <LinkLine href={chapter.url}>UNH chapter page</LinkLine>}
        <LinkLine to={{ kind: "parking", place: name }}>Parking</LinkLine>
      </div>
      {profile && profile.photos.length > 0 && <PhotoCredits photos={profile.photos} />}
    </>
  )
}

/**
 * The rooms of a place with a class under way, collapsed: each room and its class, when it ends, and what's next in
 * it today. Rooms, never a count of people, and a room with nothing on isn't said to be free
 */
const ScheduledNow = ({ name }: { name: string }) =>
  () => {
    const courses = state.courses.value
    if (!courses)
      return null
    const at = nowMs()
    const under = courses.schedule.now({ place: name }, at)
    if (!under.length)
      return null
    return (
      <details class="view-group">
        <summary><span class="eyebrow">Classes now · <Counted value={under.length} one="room" other="rooms" /></span><span class="row-state" aria-hidden="true">›</span></summary>
        <ul class="rows">{under.map(scheduled => {
          const { term, section, meeting, event } = scheduled
          const then = courses.schedule.on({ room: meeting.where }, localDay(at)).find(({ event: later }) => later.start >= event.end)
          return (
            <Row
              time={<Span {...event} />}
              what={<>{roomOf(meeting.where)} · <List type="unit" items={coursesOf(scheduled)} /></>}
              sub={<>ends in <Minutes value={minutes((event.end - at) / 1000)} />{then && <> · then {courseOf(then.section)} at <ClockTime at={new Date(then.event.start)} /></>}</>}
              onclick={() => state.go(sectionPage(term, section))}
            />
          )
        })}</ul>
        {courses.terms.length > 0 && <Source term={courses.terms[0]} extra={CLASSES_ONLY} />}
      </details>
    )
  }

/**
 * An event: when and where, and whether it's on now or ended; Directions and Remind me for getting there by its start,
 * until it's ended, where it's somewhere to get to, not the whole campus; and for one made here, its description,
 * Going, the times to pick while its time is unset, its story to share, and editing, deleting or reporting it; for
 * UNH's, where it's from, as a line in the foot; for a game played, the sport and who against as its title, then its
 * final score, and nothing to save, add or get there by. One of UNH's is as listed, and gone once no list has it; a
 * pin is as the Worker tells this device (`following`), shown as known or listed meanwhile, as a list never says
 * whose it is or who's going
 */
const EventView = ({ id }: { id: string }) => {
  /** The curated series it's a session of, if it's one's */
  const series = slugIn(id)
  const isPin = isPinId(id)
  /** The pin as the Worker last told this device of it, or none for one gone */
  const answered = r<Pin | null | undefined>(known.get(id))
  /** Why the pin's last read failed, while it's failing */
  const failure = r<string>()
  /** How it went, where that's known: deleted here by its host */
  const went = r<string>()
  /**
   * The event shown, the same one for as long as it says the same, as the Worker's answer after a list's mostly does:
   * the page is drawn again only for one that says something else, so what's open over it, as the question before
   * deleting, isn't taken away by a read that changed nothing
   */
  const found = r((): Event | Pin | null | undefined =>
    !isPin                       ? listedEvent(id) ?? null :
    answered.value !== undefined ? answered.value :
                                   listedEvent(id), { isEqual: isSameJson })
  /** Whether it's to come, on now, or ended, which the page is drawn again for as it changes */
  const phase = r(() => {
    const event = found.value
    const now = nowMs()
    return !event ? undefined : now >= event.end ? "ended" : now >= event.start ? "on" : "ahead"
  })
  /** What the Worker says of the pin now, shown and kept; none for one gone */
  const told = (pin: Pin | undefined) => {
    answered.value = pin ?? null
    failure.value = undefined
    learn(id, pin)
  }
  const read = isPin ? following(id, told, error => failure.value = error.message) : undefined
  // What comes back is shown, and the home's list asked again, as a time set or an event hidden changes it
  const { act, isActing } = acting({
    shown: () => answered.peek(),
    show:  shown => answered.value = shown,
    told,
    gone:  () => told(undefined),
    say:   words => notice.value = words,
    read,
    done:  () => void state.refreshPins()
  })
  return () => {
    const event = found.value
    if (event === undefined)
      return <p class="muted">{failure.value ?? "Loading the event…"}</p>
    if (event === null) {
      // Nowhere on the map any more
      focusOn({ kind: "event", id }, undefined)
      return <Missing what="This event is gone." why={went.value ?? (isPin ? "It may have ended, or been taken down." : "It's over, or no longer listed.")} />
    }
    const pin = event.source === "pin" ? event as Pin : undefined
    const unset = isUnset(event)
    const { game } = event
    const result = game?.result
    const isEnded = phase.value === "ended"
    /** Where it is, as somewhere to get to, which a place on the whole campus isn't */
    const place = isCampusWide(state.gazetteer.value, event.place) ? undefined : event.place
    const visit = unset || result || isEnded ? undefined : visitOf({ ...event, place })
    focusOn({ kind: "event", id }, place, visit && event.start)
    const shareIt = () => pin
      ? shareStory(pin, location.origin).then(how => notice.value = SHARED[how], (error: Error) => error.name === "AbortError" ? undefined : notice.value = error.message)
      : share(event.title)
    const actions = <>
      {pin && !unset && <Going pin={pin} act={act} isActing={isActing} />}
      {!pin && !result && <button type="button" class="button save-button" aria-pressed={r(() => state.isSessionSaved(event) ? "true" : "false")} onclick={() => saveSession(event, !state.isSessionSaved(event))}>
        <Icon name="star" /> {r(() => state.isSessionSaved(event) ? "Saved" : "Save")}
      </button>}
      {event.left !== undefined && <a class="button" href={event.url} target="_blank" rel="noopener">Sign up</a>}
      <button type="button" class="button" onclick={shareIt}>Share</button>
    </>
    return (
      <>
        <Head kind={pin && <>A UNH student{pin.spots !== undefined && <> · <Counted value={pin.spots} one="spot" other="spots" /></>}</>} title={game?.result ? `${game.sport} ${againstOf(game)}`.trim() : event.title} />
        {result && <FinalScore result={result} />}
        <p class="view-when">
          {unset ? "Time to pick" : <When {...event} />}
          {!unset && !result && phase.value === "on" && <> · <span class="on">On now</span></>}
          {!unset && !result && isEnded && " · Ended"}
        </p>
        <Facts where={whereOf(event)} place={place} />
        <PartOf event={event} />
        {event.left !== undefined && <p class="view-facts"><SpotsLeft event={event} /></p>}
        {pin && <Asked pin={pin} />}
        {visit
          ? <VisitActions visit={visit} what={event.title} remind={<RemindVisit visit={visit} />}>{actions}</VisitActions>
          : <div class="view-actions">{actions}</div>}
        {pin?.description && <p class="view-body">{pin.description}</p>}
        {pin && unset && <Times pin={pin} act={act} />}
        <div class="lines">
          {place && <LinkLine to={{ kind: "place", name: place }}>{place}</LinkLine>}
          {visit && <LinkLine to={parkingFor(visit)}>Parking</LinkLine>}
          {!unset && !result && <CalendarLine path={calendarPath("event", id)} subscribe={series && calendarPath("series", series)} />}
          {!pin && <LinkLine href={event.url}>{calendarOf(event)?.name ?? "Source"}{event.checked && <> · checked <Day of={event.checked} month="short" day="numeric" /></>}</LinkLine>}
        </div>
        {pin && <p class="view-foot muted"><Moderate pin={pin} act={act} onEdit={() => state.go({ kind: "edit", id })} onGone={() => { went.value = "You deleted it."; told(undefined); void state.refreshPins() }} onReported={hidden => notice.value = hidden ? "Reported, and hidden." : "Reported."} /></p>}
      </>
    )
  }
}

/** An event of yours to edit, in the new event's form, as the Worker last told this device of it, else as it tells it now */
const EditEventView = ({ id }: { id: string }) => {
  const found = r<Pin | null | undefined>(known.get(id))
  const problem = r<string>()
  if (!found.peek())
    social.pin(id).then(pin => found.value = pin ?? null, (error: Error) => problem.value = error.message)
  return () => {
    const pin = found.value
    return (
      pin === undefined ? <p class="muted">{problem.value ?? "Loading the event…"}</p> :
      pin === null      ? <Missing what="This event is gone." why="It may have ended, or been taken down." /> :
      // The form follows the clock on its own, as the new event's does, never remade by it
      pin.yours         ? untrack(() => <NewEventView pin={pin} />) :
                          <Missing what="Not your event." why="Only its host can edit it." />
    )
  }
}

/** The kinds of page that read the courses as they open, so those load as the page does */
const COURSE_PAGES: Page["kind"][] = ["section", "person", "room", "course", "place"]

/** The page shown, of whichever kind, with the courses loaded for those that need them */
export const PageView = ({ page }: { page: Page }) => {
  if (COURSE_PAGES.includes(page.kind))
    state.wantCourses()
  if (page.kind === "section" || page.kind === "course")
    state.wantPrereqs()
  notice.value = undefined
  return (
    <section class={page.kind === "program" ? "view program-view" : "view"}>
      {page.kind === "section" ? withCourses(`CRN ${page.crn}`, courses => {
          // A section of a term still to come, once those load
          const isLater = !courses.terms.some(term => term.code === page.term) && state.laterTerms.peek().some(term => term.code === page.term)
          if (isLater)
            state.wantLater()
          const term = (isLater ? state.later.value ?? [] : courses.terms).find(term => term.code === page.term)
          const section = term?.sections.find(section => section.crn === page.crn)
          return term && section ? <SectionView courses={courses} term={term} section={section} /> :
            isLater && !state.later.value ? <p class="muted">Loading the term…</p> :
            <Missing what={`CRN ${page.crn}`} />
        }) :
        page.kind === "person" ? withCourses("Instructor", courses => {
          const person = courses.people.find(person => person.id === page.id)
          return person ? <PersonView courses={courses} person={person} /> : <Missing what="That instructor" />
        }) :
        page.kind === "room"       ? <RoomView where={page.where} /> :
        page.kind === "course"     ? withCourses(page.code, courses => <CourseView courses={courses} code={page.code} />) :
        page.kind === "place"      ? <PlaceView name={page.name} /> :
        page.kind === "parking"    ? <ParkingView page={page} /> :
        page.kind === "area"       ? <AreaPageView page={page} /> :
        page.kind === "program"    ? <ProgramView page={page} /> :
        page.kind === "stop"       ? <StopView id={page.id} /> :
        page.kind === "bus"        ? <BusView id={page.id} /> :
        page.kind === "directions" ? <DirectionsView /> :
        page.kind === "new"        ? <NewEventView place={page.place} /> :
        page.kind === "edit"       ? <EditEventView id={page.id} /> :
        page.kind === "you"        ? <YouView /> :
        page.kind === "buses"      ? <BusesView /> :
        page.kind === "explore"    ? <ExploreView /> :
        page.kind === "activity"   ? <ActivityView id={page.id} /> :
        page.kind === "week"       ? <WeekView /> :
        page.kind === "ahead"      ? <AheadView /> :
        page.kind === "sports"     ? <SportsView /> :
        page.kind === "dining"     ? <DiningView /> :
        page.kind === "laundry"    ? <LaundryView /> :
        page.kind === "classes"    ? <ClassesView /> :
        page.kind === "phones"     ? <PhonesView /> :
                                     <EventView id={page.id} />}
      {() => notice.value && <p class="notice" role="status">{notice.value}</p>}
    </section>
  )
}
