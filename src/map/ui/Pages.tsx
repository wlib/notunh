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

import type { BruhChild } from "bruh/browser"
import { type Read, type Write, r, untrack, watch } from "bruh/reactive"
import type { Page } from "../link.mts"
import { urlOf } from "../link.mts"
import { state } from "../state/map.mts"
import { type CourseEvent, type Meeting, type Section, type Term, KINDS, codeOf, courseOf, meets, registrarUrl, rmpUrl, standing } from "../../courses/course.mts"
import type { Courses } from "../../courses/browser/terms.mts"
import { type Person, nextTeaching } from "../../courses/people.mts"
import { mailto } from "../../courses/email.mts"
import { type Dated, datedFrom, daysOf, isSaved, keyOf, patternsOf } from "../../courses/saved.mts"
import { type Room, eventOfFinal } from "../../courses/finals.mts"
import type { YourFinal } from "../state/finals.mts"
import { reqsOf } from "../../programs/prereqs.mts"
import { type Event, type Pin, LINGER, WEEK, calendarOf, eventById, placeOf, upcoming, whereOf } from "../../social/event.mts"
import { calendarPath } from "../../social/calendar.mts"
import { slugIn } from "../../social/curated.mts"
import { isUnset } from "../../social/marks.mts"
import { isPractice } from "../../social/sport.mts"
import { type Fold, type FoldKind, folded, seriesOf } from "../../social/series.mts"
import { askOf } from "../../social/ask.mts"
import * as social from "../../social/browser/api.mts"
import { share as shareStory } from "../../social/story.mts"
import { type Act, Going, Moderate, SHARED, Times } from "../../social/ui.tsx"
import { status as hallStatus, wallDate } from "../../dining/hours.mts"
import { boardableStops } from "../../transit/feed.mts"
import { distance } from "../../geo/projection.mts"
import { walkSeconds } from "../../routing/walks.mts"
import { type Occurrence, type Visit, thereBy, visitOf } from "../../shared/visit.mts"
import { type Day as CalendarDay, addDays, clockOf, daysBetween, localDay, localMinutes, nextAt } from "../../shared/time.mts"
import type { Place } from "../../places/search.mts"
import { type Chapter, chapterNamed } from "../../places/chapters.mts"
import { servicesAt } from "../../places/services.mts"
import { CATEGORIES, eraParts, profileNamed, statusText } from "../../places/profiles.mts"
import { ClockRange, ClockTime, Count, Counted, Day, DayRange, List, Minutes, Weekdays, relativeDay } from "../../shell/intl.tsx"
import { capture } from "../../shell/usage.tsx"
import { Icon } from "../../shell/ui.tsx"
import { minutes, nowMs, walkTo } from "./common.tsx"
import { ArrivalOffset, Remind } from "./Remind.tsx"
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

/** An event by its id, or another calendar's id for it, if it's one of the build's, a game played, or a public pin listed, as it is there, so its page shows at once */
const listedEvent = (id: string): Event | Pin | undefined =>
  eventById([...state.pins.peek(), ...state.events.peek().events, ...state.events.peek().games], id)

/** Minutes after midnight on Durham's clock as a range, "2:10 – 3:30 PM", as the registrar's patterns are */
export const Hours = ({ start, end }: Pick<Meeting, "start" | "end">) =>
  <ClockRange from={new Date(start * 60_000)} to={new Date(end * 60_000)} timeZone="UTC" />

/** A Durham day as a row says it: "Today", "Tomorrow", "Thu" within the week, or "Nov 28" beyond it */
export const DayName = ({ day }: { day: string }) => {
  const away = daysBetween(localDay(nowMs()), day)
  return (
    away >= 0 && away < 2 ? <>{relativeDay(away)}</> :
    away >= 0 && away < 7 ? <Day of={day} weekday="short" /> :
                            <Day of={day} month="short" day="numeric" />
  )
}

/**
 * A chip saying what's picked with the native picker laid invisibly over it, so a tap anywhere on it opens the
 * picker, which shows the value given whatever was picked in it before. Named, it's a form's field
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
      // What's picked is taken as it may be, and the field shows what that made of it, as iOS's Reset empties it
      onchange={() => {
        onpick(input.value)
        input.value = value.peek()
      }}
    />
  watch([value], () => {
    input.value = value.value
  })
  return <label class="chip pick" aria-pressed={isPressed && r(() => isPressed.value ? "true" : "false")}>{children}{input}</label>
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
    <div class="chips days" role="group" aria-label="Day">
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
        {r(() => day.value > tomorrow ? <DayName day={day.value} /> : "Other day")}
      </PickChip>
    </div>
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

/** Where a page is, marked on the map while it's shown: a place, by name, and when, as an occurrence there begins */
export const focusOn = (page: Page, name: string | undefined, at?: number) => {
  const place = placeNamed(name)
  // A map label is text the map draws, not elements, so its time is formatted here
  state.focusAt(page, place && { place, label: at === undefined ? place.name : `${place.name} · ${clockOf(at)}` })
}

/** Directions to a place from where you are, leaving now, in place of any trip planned */
const directNow = (place: Place) => {
  state.from.value = undefined
  state.by.value = undefined
  void state.directTo(place)
  return true
}

/**
 * Directions, from where you are: for a visit, there by its time less its offset, or to a place, leaving now; and
 * their page shown, from which Back returns to the page
 */
export const directions = (to: Visit | Place | undefined, what: string) => {
  if (to && ("destination" in to ? state.planVisit(to) : directNow(to))) {
    capture("visit_planned")
    state.go({ kind: "directions" })
  }
  else
    notice.value = `${what} is nowhere the map knows.`
}

/** The system's share sheet with the page's link, or the link copied where there's none */
export const share = (title: string) => {
  const url = location.origin + urlOf(state.page.peek())
  ;(navigator.share?.({ title, url }) ?? navigator.clipboard?.writeText(url).then(() => notice.value = "Link copied."))?.catch(() => {})
}

/**
 * A page's head, whose title is the page's heading while the map's own is hidden: its name, which a Back to it says,
 * short where the title's long, over what kind of thing it is where the title alone doesn't say. The clubs' is a
 * poster in sky, with what it gathers under its name, the one page in the sheet that is
 */
export const Head = ({ kind, title, name, poster }: { kind?: BruhChild, title: string, name?: string, poster?: BruhChild }) => {
  state.name.value = name ?? title
  return (
    <header class={poster ? "view-head poster sky" : "view-head"}>
      {kind && <p class="view-kind">{kind}</p>}
      <h1>{title}</h1>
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

/** The room alone, "N343", where a page has already said the building */
export const roomOf = (where: string) =>
  where.split(" ").at(-1) ?? where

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

/** A section's weekly patterns as its time column says them: "Tue Thu" over "2:10 – 3:30 PM" */
const Pattern = ({ section }: { section: Section }) => {
  const [first] = patternsOf(section)
  return first ? <><Days days={first.days} /><small><Hours {...first} /></small></> : <>Arranged</>
}

/** Where a section meets, its first room, then any other in words: "Kingsbury N343 · Fri in N113" */
const Where = ({ section }: { section: Section }) => {
  const [first, ...rest] = patternsOf(section)
  return first
    ? <>{first.where}{rest.filter(({ where }) => where !== first.where).map(({ days, where }) => <> · <Days days={days} /> in {roomOf(where)}</>)}</>
    : <>{section.meetings[0]?.where ?? ""}</>
}

const Loading = () =>
  r(() => <p class="muted">{state.coursesFailed.value ? "The courses couldn't load. Try again once online." : "Loading courses…"}</p>)

/** The courses, once loaded, to show a page of */
export const withCourses = (show: (courses: Courses) => BruhChild) =>
  r(() => state.courses.value ? show(state.courses.value) : <Loading />)

const Missing = ({ what, why = "Not in the terms notunh has now." }: { what: string, why?: string }) =>
  <>
    <Head title={what} />
    <p class="muted">{why}</p>
  </>

/** Where to go, how long it takes from here, and when to leave to be there in time, as a page's facts say */
export const Facts = ({ where, place, visit, extra }: { where: string, place?: string, visit?: Visit, extra?: string }) =>
  r(() => {
    const walk = walkTo(placeNamed(place))
    return (
      <p class="view-facts">
        <strong>{where}</strong>
        {extra && ` · ${extra}`}
        {walk !== undefined && <> · <Minutes value={minutes(walk)} /> walk</>}
        {walk !== undefined && visit && thereBy(visit) - walk * 1000 > nowMs() && <> · leave by <ClockTime at={new Date(thereBy(visit) - walk * 1000)} /></>}
      </p>
    )
  })

/** A class's place on the map, from the meeting, or else the section's first placed meeting */
const placeOfSection = (section: Section, event?: CourseEvent) =>
  event?.place ?? section.meetings.find(({ place }) => place)?.place

/** What a course needs and unlocks, the unlocks as links to their pages, while the prerequisites load */
const Needs = ({ code }: { code: string }) =>
  r(() => {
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
  })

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
 * common exam is in, one of which is yours. A device the Worker says isn't verified is told how to see it, while the
 * term's finals are still to come
 */
const SectionFinal = ({ term, section, finals }: { term: Term, section: Section, finals?: [string, string] }) =>
  r(() => {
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
    return verified.value === null && finals && localDay(nowMs()) <= finals[1] && meets(section) && (
      <Line label="Final"><span class="muted">Verify your UNH email in <Go to={{ kind: "you" }}>You</Go> for its time and room</span></Line>
    )
  })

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
      {r(() => {
        void nextId.value
        const event = next.peek()
        focusOn(sectionPage(term, section), event?.place ?? place, event?.start)
        if (!event)
          return <p class="muted">No more meetings this term.</p>
        const visit = visitOf(event)
        return (
          <div>
            <p class="view-label">{event.start <= nowMs() ? "Now" : event.key === "final" ? "Final" : "Next"}</p>
            <p class="view-when"><When {...event} /></p>
            <Facts where={event.where} place={event.place} visit={visit} />
          </div>
        )
      })}
      <div class="view-actions">
        {r(() => next.value?.place && <button type="button" class="button primary" onclick={() => directions(next.peek() && visitOf(next.peek()!), codeOf(section))}>Directions</button>)}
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
        <SectionFinal term={term} section={section} finals={finals} />
        {section.instructors.map(instructor =>
          <Line label="Instructor">
            <Go to={personPage(instructor)}>{instructor.name} ›</Go>
            <a class="go" href={rmpUrl(instructor.name)} target="_blank" rel="noopener">RateMyProfessors ›</a>
          </Line>
        )}
        {r(() => {
          void nextId.value
          const visit = !isFinal.peek() && next.peek() && visitOf(next.peek()!)
          // For this class, meeting after meeting (src/reminders/queue.mts), saved or not
          return visit && (
            <div class="line remind-line">
              <span>Reminder</span>
              <Remind visit={visit} offset={r(0)} section={{ id: key, resolve: state.resolveClass }} />
            </div>
          )
        })}
        {meets(section) && <CalendarLine path={calendarPath("section", term.code, section.crn)} subscribe={calendarPath("section", term.code, section.crn)} />}
        <Needs code={courseOf(section)} />
        <Line label="Seats, restrictions"><a class="go" href={registrarUrl(term.code, section.crn)} target="_blank" rel="noopener">Course Search ›</a></Line>
        {place && <LinkLine to={{ kind: "place", name: place }}>{place}</LinkLine>}
        {r(() => {
          void nextId.value
          const visit = next.peek() && visitOf(next.peek()!)
          return visit && <LinkLine to={parkingFor(visit)}>Parking</LinkLine>
        })}
      </div>
      <Source term={term} extra={<> · CRN {section.crn}{finals && <> · finals <DayRange from={finals[0]} to={finals[1]} /></>}</>} />
    </>
  )
}

const PersonView = ({ courses, person }: { courses: Courses, person: Person }) => {
  const offset = r(0)
  const teaching = r(() => nextTeaching(person, courses.calendar, nowMs()))
  const nextId = r(() => teaching.value.next?.id)
  const codes = [...new Set(person.teaching.map(({ section }) => courseOf(section)))]
  return (
    <>
      <Head kind={<>Instructor · <List type="unit" items={codes} /></>} title={person.name} />
      {r(() => {
        void nextId.value
        const { current, next } = teaching.peek()
        focusOn({ kind: "person", id: person.id }, next?.place ?? current?.place, next?.start)
        return (
          <div>
            {current && <p class="muted">Now: {courseOf(current.section)} in {current.where}, till <ClockTime at={new Date(current.end)} /></p>}
            <p class="view-label">Next</p>
            {next
              ? <NextClass next={next} offset={offset} />
              : <p class="muted">No more classes scheduled this term.</p>}
          </div>
        )
      })}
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
 * What a page offers for the visit it leads with: when to be there, Directions with when to leave for that, whatever
 * else goes beside it, and Remind, which shares the offset
 */
const VisitActions = ({ visit, offset, what, children }: { visit: Visit, offset: Write<number>, what: string, children?: BruhChild }) =>
  <>
    <ArrivalOffset offset={offset} at={visit.arriveBy} />
    <div class="view-actions">
      <button type="button" class="button primary" onclick={() => directions({ ...visit, offset: offset.peek() }, what)}>
        Directions{r(() => {
          const walk = walkTo(placeNamed(visit.destination.place))
          const leave = walk === undefined ? undefined : thereBy({ ...visit, offset: offset.value }) - walk * 1000
          return leave !== undefined && leave > nowMs() && <> · leave <ClockTime at={new Date(leave)} /></>
        })}
      </button>
      {children}
    </div>
    <Remind visit={visit} offset={offset} />
  </>

/** A person's next class: when, where, and what to do about getting there */
const NextClass = ({ next, offset }: { next: CourseEvent & { section: Section }, offset: Write<number> }) => {
  const visit = visitOf(next)
  const minutesAway = Math.round((next.start - nowMs()) / 60_000)
  return (
    <>
      {/* bruh has no relative time element: "in" is said here, and the minutes are its number's */}
      <p class="view-when"><When {...next} />{minutesAway < 60 && <span class="muted"> · in <Minutes value={Math.max(1, minutesAway)} /></span>}</p>
      <Facts where={next.where} place={next.place} extra={codeOf(next.section)} />
      {visit && <VisitActions visit={visit} offset={offset} what={codeOf(next.section)} />}
    </>
  )
}

/** Every class a person is scheduled to teach in the coming week, and their sections that don't meet in it */
const Week = ({ person, courses }: { person: Person, courses: Courses }) =>
  r(() => {
    const live = person.teaching.filter(({ term }) => courses.terms.includes(term))
    const week = datedFrom(live, courses.calendar, nowMs())
    const quiet = live.filter(({ section }) => !week.some(dated => dated.section === section))
    return (
      <>
        <h3 class="eyebrow">This week</h3>
        {week.length
          ? <ul class="rows">{week.map(dated => <ClassRow dated={dated} />)}</ul>
          : <p class="muted">No classes scheduled this week.</p>}
        {quiet.length > 0 && <>
          <h3 class="eyebrow">Also teaching</h3>
          <ul class="rows">{quiet.map(({ term, section }) => <SectionRow term={term} section={section} />)}</ul>
        </>}
      </>
    )
  })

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

/** A section as a row: its weekly pattern, its code and title, where it meets and who teaches it, and its CRN */
export const SectionRow = ({ term, section, aside, class: className }: { term: Term, section: Section, aside?: BruhChild, class?: Read<string | undefined> }) =>
  <Row
    class={className}
    aside={aside}
    time={<Pattern section={section} />}
    what={`${codeOf(section)} · ${section.title}`}
    sub={<><Where section={section} />{section.instructors.length > 0 && <>{"\u00a0· "}<List items={section.instructors.map(({ name }) => name)} /></>}</>}
    standing={section.crn}
    onclick={() => state.go(sectionPage(term, section))}
  />

/** A term's sections of a course, or that it isn't offered, which a term to come leaves unsaid */
const Offered = ({ term, code, isLater }: { term: Term, code: string, isLater?: boolean }) => {
  const sections = term.sections.filter(section => courseOf(section) === code)
  return (!isLater || sections.length > 0) && (
    <>
      <h3 class="eyebrow">{term.name}</h3>
      {sections.length
        ? <ul class="rows">{sections.map(section => <SectionRow term={term} section={section} />)}</ul>
        : <p class="muted">Not offered.</p>}
    </>
  )
}

/** A course's page: what it needs and unlocks, and its sections in each live term, then in the terms to come as they load */
const CourseView = ({ courses, code }: { courses: Courses, code: string }) => {
  state.wantLater()
  const title = courses.terms.flatMap(term => term.sections).find(section => courseOf(section) === code)?.title
  return (
    <>
      <Head title={title ? `${code} · ${title}` : code} name={code} />
      <div class="lines">
        <Needs code={code} />
        <ProgramsLine code={code} />
      </div>
      {courses.terms.map(term => <Offered term={term} code={code} />)}
      {r(() => state.later.value?.map(term => <Offered term={term} code={code} isLater />) ?? (state.laterTerms.value.length > 0 && <p class="muted">Loading <List items={state.laterTerms.value.map(({ name }) => name)} />…</p>))}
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

const weekdayFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "America/New_York" })

/** What a save says for a few seconds, with the activity it offers to follow: "Saved Tuesday", Follow Yin Yoga */
const savedNotice = r<{ day: string, follow?: { key: string, name: string } }>()
let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** The save's notice, at the sheet's foot */
export const Toast = () =>
  <div class="toast-slot" aria-live="polite">
    {r(() => {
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
    })}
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
    aria-label={`Save ${event.title} on ${weekdayFormat.format(event.start)}`}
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
  const details: HTMLDetailsElement =
    <details open={openFolds.has(id)} ontoggle={() => details.open ? openFolds.add(id) : openFolds.delete(id)}>
      <summary class="row">
        <span class="row-time">{localDay(next.start) === day || !day ? <ClockTime at={new Date(next.start)} /> : <DayName day={localDay(next.start)} />}<small>next</small></span>
        <span class="row-what">
          <strong class="truncate">{FOLDED[fold]} · <Count value={events.length} />{isToday && " today"}</strong>
          <span class="muted truncate">Next: {next.title}{next.where && ` · ${next.where}`}</span>
        </span>
        <span class="row-state">›</span>
      </summary>
      <ul class="rows">{events.map(event => <EventRow event={event} day={day} muted={fold === "practice"} />)}</ul>
    </details>
  return <li class={`fold fold-${fold}`}>{details}</li>
}

/**
 * A list's events as folded in src/social/series.mts, the same in every list: one-offs and what's yours as rows, at
 * most `rows` of the one-offs, then each kind of what recurs as one line, the sooner next first, or in a list with
 * no cap, a kind with one event as a row among the rest by its time. What else is yours at a time, as a saved class is
 * on the home, is given as rows of its own and takes its place among them by when
 */
export const EventLines = ({ events, day, standing, rows: most, also = [] }: { events: (Event | Pin)[], day?: string, standing?: BruhChild, rows?: number, also?: { start: number, row: BruhChild }[] }) =>
  r(() => {
    const keys = state.recurringKeys.value
    const { rows, folds } = folded(events, key => keys.has(key), state.yours, nowMs())
    // What's yours is never what the cap leaves out
    const kept = [...rows.filter(state.yours), ...rows.filter(event => !state.yours(event)).slice(0, most)]
    // A fold of one is a row, which in a list told whole, as a day of the week is, takes its place by its time
    const lone = most === undefined ? folds.filter(({ events }) => events.length === 1) : []
    const rest = folds.filter(fold => !lone.includes(fold))
    return <>
      {[
        ...kept.map(event => ({ start: event.start, row: <EventRow event={event} day={day} standing={isPractice(event) ? undefined : standing} /> as BruhChild })),
        ...lone.map(({ fold, events: [event] }) => ({ start: event.start, row: <EventRow event={event} day={day} muted={fold === "practice"} /> as BruhChild })),
        ...also
      ]
        .sort((a, b) => a.start - b.start)
        .map(({ row }) => row)}
      {rest.map(fold => fold.events.length === 1
        ? <EventRow event={fold.events[0]} day={day} muted={fold.fold === "practice"} />
        : <FoldRow fold={fold} day={day} />)}
    </>
  })

/** How many events search lists */
const FOUND = 5

/** Search's events: those still to come whose title or place has every word typed, soonest first, but a series' sessions */
export const EventResults = ({ query }: { query: Read<string> }) =>
  r(() => {
    const words = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(word => word.length > 1)
    if (!words.length)
      return null
    const now = nowMs()
    const events = [...new Map([...state.events.value.events, ...state.pins.value].map(event => [event.id, event])).values()]
    const matched = events
      .filter(event => event.end + LINGER > now && words.every(word => `${event.title} ${event.place ?? ""} ${event.where}`.toLocaleLowerCase().includes(word)))
      .sort((a, b) => a.start - b.start)
    // A series is told once, by Clubs & activities, so its sessions don't fill the events found
    const keys = state.recurringKeys.value
    const found = [...new Map(matched.filter(event => !keys.has(seriesOf(event)?.key ?? "")).map(event => [event.id, event])).values()].slice(0, FOUND)
    return found.length > 0 && <Group label="Events">{found.map(event => <EventRow event={event} />)}</Group>
  })

/** The dining hall a place is, by name, with its hours, where the menus know it */
const hallOf = (name: string) => {
  const menus = state.menus.value
  const hall = menus.halls.find(hall => hall.name === name)
  const hours = hall && menus.hours[hall.id]
  return hours && { hall, hours }
}

/** A dining hall's standing now: "open till 8:00 PM", or "opens 11:00 AM", or "closed today" */
const HallHours = ({ name }: { name: string }) =>
  r(() => {
    const found = hallOf(name)
    if (!found)
      return null
    const at = nowMs()
    const standing = hallStatus(found.hours, { day: localDay(at), minute: localMinutes(at) })
    return (
      standing.isOpen ? <>open till <ClockTime at={wallDate(standing.closes)} timeZone="UTC" /></> :
      standing.opens  ? <>opens {localDay(at) !== standing.opens.day && <><Day of={standing.opens.day} weekday="short" /> </>}<ClockTime at={wallDate(standing.opens)} timeZone="UTC" /></> :
                        <>closed</>
    )
  })

/** How far a stop may be to count as a place's own */
const NEARBY_M = 400

/** The stop nearest a place that buses pick up at, and its next departures in brief, which opens the stop */
const NearestStop = ({ place }: { place: Place }) =>
  r(() => {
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
        <h3 class="eyebrow">Nearby</h3>
        <ul class="rows">
          <Row
            what={nearest.stop.name}
            sub={r(() => departures.value.length
              ? <span class="nearby-buses">{departures.value.slice(0, 3).map(({ route, shown, wait }) => <span><RouteBadge route={route} /> {shown[0] ? <Soon time={shown[0].time} /> : wait && <>every <Minutes value={minutes(wait.headway)} /></>}</span>)}</span>
              : "No buses in the next few hours"
            )}
            standing={<><Minutes value={minutes(walkSeconds(nearest.meters))} /> walk</>}
            onclick={() => state.go({ kind: "stop", id: nearest.stop.id })}
          />
        </ul>
      </>
    )
  })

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
 * with a new event as the last row, the stop beside it, the classes under way, a building's facts, a reminder to leave
 * to be there by a time, parking, and who took the photos
 */
const PlaceView = ({ name }: { name: string }) => {
  const place = placeNamed(name)
  if (!place)
    return <Missing what={name} why="Nowhere the map knows." />
  focusOn({ kind: "place", name }, name)
  const chapter = chapterNamed(name)
  const profile = profileNamed(state.profiles.peek(), name)
  const standing = profile && statusText(profile)
  const by = r<number>()
  const time: HTMLInputElement = <input type="time" aria-label="Be there by" onchange={() => by.value = time.value ? nextAt(time.value, nowMs()) : undefined} />
  return (
    <>
      <Head kind={chapter ? <ChapterKind chapter={chapter} /> : profile && CATEGORIES[profile.category]} title={name} />
      {chapter && <ChapterFacts chapter={chapter} />}
      {r(() => {
        const walk = walkTo(place)
        const hall = hallOf(name)
        const items: BruhChild[] = [...profile ? eraParts(profile) : hall ? ["Dining hall"] : [], ...walk !== undefined ? [<><Minutes value={minutes(walk)} /> walk</>] : [], ...hall ? [<HallHours name={name} />] : []]
        // Joined as text rather than by a list element, which fills in a tick later and would reflow the page under a scroll restored
        return items.length > 0 && <p class="view-facts">{items.flatMap((item, i) => i ? [" · ", item] : [item])}</p>
      })}
      {standing && <p class="view-facts">{standing}</p>}
      <div class="view-actions">
        <button type="button" class="button primary" onclick={() => directions(place, name)}>Directions</button>
        <button type="button" class="button" onclick={() => share(name)}>Share</button>
      </div>
      <PlaceGlance name={name} />
      {profile && profile.photos.length > 0 && <Photos name={name} photos={profile.photos} />}
      {profile && <Rating profile={profile} ranked={state.profiles.peek().ranked} />}
      {r(() => {
        const here = state.todayList.value.filter(event => event.place === name)
        const week = upcoming(state.events.value.events.filter(event => event.place === name), nowMs(), WEEK).flatMap(({ day, events }) => events.map(event => ({ day, event })))
        return <>
          {here.length > 0 && <>
            <h3 class="eyebrow">Here today</h3>
            <ul class="rows"><EventLines events={here} /></ul>
          </>}
          <h3 class="eyebrow">This week</h3>
          <ul class="rows">
            <EventLines events={week.map(({ event }) => event)} day="" />
            <NewEvent place={name} />
          </ul>
        </>
      })}
      <SeriesHere name={name} />
      <NearestStop place={place} />
      <SpacesHere name={name} />
      <ScheduledNow name={name} />
      {profile && <About profile={profile} />}
      <div class="lines">
        {profile?.more.map(({ label, url }) => <LinkLine href={url}>{label}</LinkLine>)}
        {servicesAt(name).map(({ label, url }) => <LinkLine href={url}>{label}</LinkLine>)}
        {chapter && <LinkLine href={chapter.url}>UNH chapter page</LinkLine>}
        <div class="line remind-line place-by">
          <label>Remind me to leave for here by</label>
          {time}
          {r(() => by.value !== undefined && <Remind visit={{ destination: { place: name, where: "" }, arriveBy: by.value, offset: 0 }} offset={r(0)} />)}
        </div>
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
  r(() => {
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
        <ul class="rows">{under.map(({ term, section, meeting, event, also }) => {
          const then = courses.schedule.on({ room: meeting.where }, localDay(at)).find(({ event: later }) => later.start >= event.end)
          return (
            <Row
              time={<Span {...event} />}
              what={<>{roomOf(meeting.where)} · <List type="unit" items={[section, ...also].map(courseOf)} /></>}
              sub={<>ends in <Minutes value={minutes((event.end - at) / 1000)} />{then && <> · then {courseOf(then.section)} at <ClockTime at={new Date(then.event.start)} /></>}</>}
              onclick={() => state.go(sectionPage(term, section))}
            />
          )
        })}</ul>
        {courses.terms.length > 0 && <Source term={courses.terms[0]} extra={CLASSES_ONLY} />}
      </details>
    )
  })

/**
 * An event: when and where, Directions and Remind for getting there by its start, and for one made here, its
 * description, Going, the times to pick while its time is unset, its story to share, and editing, deleting or
 * reporting it; for UNH's, where it's from, as a line in the foot; for a game played, the sport and who against as
 * its title, then its final score, and nothing to save, add or get there by
 */
const EventView = ({ id }: { id: string }) => {
  /** The curated series it's a session of, if it's one's */
  const series = slugIn(id)
  const found = r<Event | Pin | null | undefined>(known.get(id) ?? listedEvent(id))
  const problem = r<string>()
  const offset = r(0)
  /** What the Worker says of the pin now, shown and kept; none for one gone */
  const told = (pin: Pin | undefined) => {
    found.value = pin ?? null
    learn(id, pin)
  }
  // A pin is asked for afresh, as what's known or listed may be stale, and a list never says whose it is or who's
  // going; so is an id no list has, which may be a link-only pin's. One of UNH's is as listed
  const shown = found.peek()
  if (!shown || shown.source === "pin")
    social.pin(id).then(told, (error: Error) => problem.value = error.message)
  // What comes back is shown, and the home's list asked again, as a time set or an event hidden changes it
  const act: Act = f => () => {
    notice.value = undefined
    f().then(result => {
      if (result && "refused" in result)
        return notice.value = result.refused
      if (result)
        told(result)
      void state.refreshPins()
    }, (error: Error) => notice.value = error.message)
  }
  return r(() => {
    if (found.value === undefined)
      return <p class="muted">{problem.value ?? "Loading the event…"}</p>
    if (found.value === null)
      return <Missing what="This event is gone." why="It may have ended, or been taken down." />
    const event = found.value
    const pin = event.source === "pin" ? event as Pin : undefined
    const unset = isUnset(event)
    const { game } = event
    const result = game?.result
    const visit = unset || result ? undefined : visitOf(event)
    focusOn({ kind: "event", id }, event.place, visit && event.start)
    const isAsked = pin && !unset && !pin.isGoing && pin.chosen !== undefined && (pin.marked?.includes(pin.chosen) ?? false)
    const shareIt = () => pin
      ? shareStory(pin, location.origin).then(how => notice.value = SHARED[how], (error: Error) => error.name === "AbortError" ? undefined : notice.value = error.message)
      : share(event.title)
    const actions = <>
      {pin && !unset && <Going pin={pin} act={act} />}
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
        <p class="view-when">{unset ? "Time to pick" : <When {...event} />}</p>
        <Facts where={whereOf(event)} place={event.place} />
        <PartOf event={event} />
        {event.left !== undefined && <p class="view-facts"><SpotsLeft event={event} /></p>}
        {isAsked && <p class="ask" role="status">{askOf(pin).title}</p>}
        {visit
          ? <VisitActions visit={visit} offset={offset} what={event.title}>{actions}</VisitActions>
          : <div class="view-actions">{actions}</div>}
        {pin?.description && <p class="view-body">{pin.description}</p>}
        {pin && unset && <Times pin={pin} act={act} />}
        <div class="lines">
          {event.place && <LinkLine to={{ kind: "place", name: event.place }}>{event.place}</LinkLine>}
          {visit && <LinkLine to={parkingFor(visit)}>Parking</LinkLine>}
          {!unset && !result && <CalendarLine path={calendarPath("event", id)} subscribe={series && calendarPath("series", series)} />}
          {!pin && <LinkLine href={event.url}>{calendarOf(event)?.name ?? "Source"}{event.checked && <> · checked <Day of={event.checked} month="short" day="numeric" /></>}</LinkLine>}
        </div>
        {pin && <p class="view-foot muted"><Moderate pin={pin} act={act} onEdit={() => state.go({ kind: "edit", id })} onGone={() => told(undefined)} onReported={hidden => notice.value = hidden ? "Reported, and hidden." : "Reported."} /></p>}
      </>
    )
  })
}

/** An event of yours to edit, in the new event's form, as the Worker last told this device of it, else as it tells it now */
const EditEventView = ({ id }: { id: string }) => {
  const found = r<Pin | null | undefined>(known.get(id))
  const problem = r<string>()
  if (!found.peek())
    social.pin(id).then(pin => found.value = pin ?? null, (error: Error) => problem.value = error.message)
  return r(() => {
    const pin = found.value
    return (
      pin === undefined ? <p class="muted">{problem.value ?? "Loading the event…"}</p> :
      // The form follows the clock on its own, as the new event's does, never remade by it
      pin?.yours        ? untrack(() => <NewEventView pin={pin} />) :
                          <Missing what="Not your event." why="Only its host can edit it." />
    )
  })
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
      {page.kind === "section" ? withCourses(courses => {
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
        page.kind === "person" ? withCourses(courses => {
          const person = courses.people.find(person => person.id === page.id)
          return person ? <PersonView courses={courses} person={person} /> : <Missing what="That instructor" />
        }) :
        page.kind === "room"       ? <RoomView where={page.where} /> :
        page.kind === "course"     ? withCourses(courses => <CourseView courses={courses} code={page.code} />) :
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
      {r(() => notice.value && <p class="notice" role="status">{notice.value}</p>)}
    </section>
  )
}
