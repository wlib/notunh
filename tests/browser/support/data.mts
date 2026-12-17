// The built site's own data (NOTUNH_DIST), read as its pages read it: by the names the map page's head gives its data
// files (src/shell/manifest.mts), so a spec makes its grid from whatever the build has, the real nightly inputs or
// the fixtures (NOTUNH_OFFLINE), and never from a name written here. `things` has an ordinary and an odd example of
// every kind of thing with a page, chosen by what they are, and `grid` is those the build has; a kind it lacks is
// undefined, for a grid to skip with a reason.
//
// And what the build's data would be were it of now: `shifted…` gives the JSON, and `route…` answers a page with it.
// A route answers only where no service worker does, so block them (`serviceWorkers: "block"`) or check it fired
// (`routed` in support/contexts.mts)

import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { BrowserContext, Page } from "@playwright/test"
import * as v from "valibot"
import { buildOf } from "../../../src/shell/manifest.mts"
import { urlOf } from "../../../src/map/link.mts"
import { Gazetteer } from "../../../src/places/gazetteer.mts"
import type { Places } from "../../../src/places/buildings.mts"
import type { Profiles } from "../../../src/places/profiles.mts"
import { CHAPTERS, isPlaced } from "../../../src/places/chapters.mts"
import type { FeedData } from "../../../src/transit/feed.mts"
import type { ParkingData } from "../../../src/parking/sources.mts"
import type { EventsData, Event } from "../../../src/social/event.mts"
import { seriesOf } from "../../../src/social/series.mts"
import { isPractice } from "../../../src/social/sport.mts"
import { type CoursesIndex, type TermFile, courseOf } from "../../../src/courses/course.mts"
import { emptyCalendar } from "../../../src/courses/calendar.mts"
import type { PrereqsIndex } from "../../../src/programs/prereqs.mts"
import type { Programs } from "../../../src/programs/program.mts"
import type { MenusIndex } from "../../../src/dining/menus.mts"
import type { Machine, RoomLive } from "../../../src/laundry/infer.mts"
import { ROOMS, pathOf } from "../../../src/laundry/rooms.mts"
import { type Day, HOUR, addDays, daysBetween, localDay, weekday } from "../../../src/shared/time.mts"

const DIST = process.env.NOTUNH_DIST!

/** What the map's page names: its release, its code, and each data file by name */
export const build = buildOf(readFileSync(join(DIST, "map/index.html"), "utf8"))

/** A file of the build, by its path from the origin */
export const file = <T,>(path: string) =>
  JSON.parse(readFileSync(join(DIST, path), "utf8")) as T

/** A data file of the map's page by its name in the head, like "gazetteer", or none where the build names none */
export const named = <T,>(name: string) =>
  name in build.data ? file<T>(build.data[name]) : undefined

/** A route's pattern for a data file by its name in the head, whatever hash the build gave it */
export const patternOf = (name: string) =>
  new RegExp(`/assets/${name}-[\\w-]+\\.json$`)

const gazetteer = v.parse(Gazetteer, named("gazetteer") ?? { places: [] })
const places    = named<Places>("places")
const feed      = named<FeedData>("gtfs")
const parking   = named<ParkingData>("parking")
const events    = named<EventsData>("events")
const courses   = named<CoursesIndex>("courses")
const prereqs   = named<PrereqsIndex>("prereqs")
const profiles  = named<Profiles>("profiles")

/** The build's dining menus, if it has any */
export const menus = named<MenusIndex>("menus")

/**
 * The first day any hall has a menu for, which a spec that needs a menu sets its clock to, at noon, when lunch is on;
 * none in a build with no menus
 */
export const menuDay: Day | undefined = Object.values(menus?.days ?? {}).flatMap(days => Object.keys(days)).sort()[0]

/** That day's menu files, every hall's, by their paths */
export const menuDayFiles = Object.values(menus?.days ?? {}).flatMap(days => menuDay && days[menuDay] ? [`/data/dining/${days[menuDay].file}.json`] : [])

/** Whether the build has the map's tiles, without which its map never loads, as a build from the fixtures hasn't */
export const hasTiles = (named<{ folders?: string[] }>("tiles")?.folders ?? []).length > 0

/** The terms the build has, the earliest first, each with its sections */
export const terms = (courses?.terms ?? []).toSorted((a, b) => a.from.localeCompare(b.from)).map(entry => ({ ...entry, sections: file<TermFile>(entry.file).sections }))

const KINDS = ["place", "stop", "area", "room", "laundry", "dining", "chapter", "profile", "program", "course", "section", "event"] as const

/** A kind of thing with a page of its own */
export type Kind = typeof KINDS[number]

/**
 * A thing with a page: its kind, whether it's the odd one of its kind, the name its page is headed by or contains,
 * the page's path, where it is, as lon, lat, where the data says, and the building it's in, by the map's name for it,
 * where that's another name, as a laundry room's is
 */
export type Thing = { kind: Kind, isOdd: boolean, name: string, path: string, at?: [lon: number, lat: number], building?: string }

type Candidate = Omit<Thing, "kind" | "isOdd">

/** How odd a name is: punctuated before plain, then longer before shorter */
const oddness = (name: string) =>
  (/[^\p{L}\p{N} ]/u.test(name) ? 1000 : 0) + name.length

/**
 * An ordinary one and an odd one of some things: the ordinary has the plainest name of middling length, and the odd
 * the longest punctuated one, or the longest where none is punctuated. By name alone, so the same build gives the
 * same two whatever order its data is in; one thing alone is ordinary, and none is neither
 */
const pair = (kind: Kind, candidates: Candidate[]): { ordinary?: Thing, odd?: Thing } => {
  const byName   = [...new Map(candidates.map(candidate => [candidate.name, candidate])).values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const byOdd    = byName.toSorted((a, b) => oddness(a.name) - oddness(b.name))
  const plain    = byOdd.filter(({ name }) => oddness(name) < 1000)
  const ordinary = plain[plain.length >> 1] ?? byOdd[0]
  const odd      = byOdd.findLast(candidate => candidate !== ordinary)
  return { ordinary: ordinary && { kind, isOdd: false, ...ordinary }, odd: odd && { kind, isOdd: true, ...odd } }
}

const placed   = new Map(gazetteer.places.map(place => [place.name, place]))
const placeOf  = (name: string): Candidate[] => {
  const place = placed.get(name)
  return place ? [{ name, path: urlOf({ kind: "place", name }), at: place.at }] : []
}
const sections = terms.flatMap(term => term.sections.map(section => ({ term, section })))

/**
 * A laundry hall's room, by the building's name: its own, or one a word longer or shorter, as "Christensen" is
 * Christensen Hall's and "Stoke Hall G05" is Stoke Hall's, whose page is at the room's path and not the building's
 */
const roomIn = (building: string) =>
  ROOMS.find(({ name }) => name === building) ?? ROOMS.find(({ name }) => building.startsWith(`${name} `) || name.startsWith(`${building} `))

/**
 * An ordinary and an odd example of every kind of thing: a building; a bus stop; a parking area; a room classes meet
 * in; a laundry hall's room, whose page is the laundry page's, which asks the Worker for its machines; a dining hall, a
 * chapter's house, and a profiled building, each a place's page that says more; a program; a course; a section; and
 * an event, which may be over by now, the build's being of whenever it was made (`shiftedEvents` gives ones that
 * aren't)
 */
export const things: Record<Kind, { ordinary?: Thing, odd?: Thing }> = {
  place:   pair("place",   gazetteer.places.filter(({ kind }) => kind === "building").map(({ name, at }) => ({ name, path: urlOf({ kind: "place", name }), at }))),
  stop:    pair("stop",    (feed?.stops ?? []).map(({ id, name, lon, lat }) => ({ name, path: urlOf({ kind: "stop", id }), at: [lon, lat] }))),
  area:    pair("area",    (parking?.areas ?? []).map(({ id, name, at }) => ({ name, path: urlOf({ kind: "area", id }), at }))),
  room:    pair("room",    sections.flatMap(({ section }) => section.meetings.filter(({ place }) => place).map(({ where, place }) => ({ name: where, path: urlOf({ kind: "room", where }), at: placed.get(place!)?.at })))),
  laundry: pair("laundry", (places?.buildings ?? []).filter(({ kind }) => kind === "laundry").flatMap(({ name, lon, lat }) => {
    const room = roomIn(name)
    return room ? [{ name: room.name, path: pathOf(room.id), at: [lon, lat] as [number, number], building: name }] : []
  })),
  dining:  pair("dining",  (menus?.halls ?? []).flatMap(({ name }) => placeOf(name))),
  chapter: pair("chapter", CHAPTERS.filter(isPlaced).flatMap(({ name }) => placeOf(name))),
  profile: pair("profile", Object.keys(profiles?.profiles ?? {}).flatMap(placeOf)),
  program: pair("program", (prereqs?.programs ? file<Programs>(prereqs.programs).programs : []).map(({ slug, title }) => ({ name: title, path: urlOf({ kind: "program", slug }) }))),
  course:  pair("course",  sections.map(({ section }) => ({ name: courseOf(section), path: urlOf({ kind: "course", code: courseOf(section) }) }))),
  section: pair("section", sections.map(({ term, section }) => ({ name: section.title, path: urlOf({ kind: "section", term: term.code, crn: section.crn }) }))),
  // An event of its own, not a session of a club's or a program's series, which search and the week tell as the series
  event:   pair("event",   (events?.events ?? []).filter(event => !seriesOf(event)).map(({ id, title, place }) => ({ name: title, path: urlOf({ kind: "event", id }), at: place === undefined ? undefined : placed.get(place)?.at })))
}

/** Every example the build has, an ordinary then an odd one of each kind, for a grid's rows */
export const grid: Thing[] = KINDS.flatMap(kind => [things[kind].ordinary, things[kind].odd].filter(thing => thing !== undefined))

/** The kinds the build has no example of, for a grid to say it skipped */
export const lacking: Kind[] = KINDS.filter(kind => !things[kind].ordinary)

/**
 * The name a thing's page is headed by, and a row of it shows: its own, but a room's, whose building is said as the
 * map names it, not as 25Live writes it ("Paul College G59" for "Paul College Business&Econ G59"), so the room's
 * number alone
 */
export const titleOf = (kind: Kind, name: string) =>
  kind === "room" ? name.split(" ").at(-1)! : name

//#region The build's data as of now

/** Answers a page's or a context's requests for a data file, by its name in the head, with other JSON */
const routeNamed = (target: Page | BrowserContext, name: string, json: unknown) =>
  target.route(patternOf(name), route => route.fulfill({ json }))

/**
 * The build's placed events, or others given, as of now: each an hour long and an hour after the last, the first
 * starting on the next whole hour, in the order given, a game among them as yet unplayed
 */
export const shiftedEvents = (now: number, given: readonly Event[] = (events?.events ?? []).filter(({ place }) => place)): EventsData => {
  const first = Math.ceil((now + 1) / HOUR) * HOUR
  return {
    fetched: now,
    events:  given.map((event, i) => ({ ...event, start: first + i * HOUR, end: first + (i + 1) * HOUR, ...event.game && { game: { ...event.game, result: undefined } } })),
    orgs:    events?.orgs ?? [],
    games:   []
  }
}

export const routeEvents = (target: Page | BrowserContext, now: number, given?: readonly Event[]) =>
  routeNamed(target, "events", shiftedEvents(now, given))

/** The build's events as of now, every one, those with no place too, as the grids' rows are of them all */
export const routeAllEvents = (page: Page) =>
  routeEvents(page, Date.now(), events?.events)

/**
 * The build's first placed event that's no game or practice, as of now, which the map's home lists once its events are
 * of today, on a row of its own rather than among a club's practices
 */
export const listedEvent = shiftedEvents(Date.now()).events.find(event => event.place && !event.game && !isPractice(event))

/** Where a shifted term's file is served, which no build's is */
const TERM_FILE = "/data/courses/shifted.json"

/**
 * A term as of now: its index, with its calendar's dates, and its file, every day moved by whole weeks so the week
 * that was `week` weeks into it is this one, and so each class keeps its weekday. The build's first term eight weeks
 * in unless another's given, as tests/courses/fixtures.mts' `fall` is; none where the build has no term
 */
export const shiftedTerm = (now: number, term: { code: string, name: string, from: Day, to: Day, sections: TermFile["sections"] } | undefined = terms[0], week = 7): { index: CoursesIndex, file: TermFile } | undefined => {
  if (!term)
    return
  const monday = addDays(localDay(now), -weekday(localDay(now)))
  const shift  = daysBetween(addDays(term.from, week * 7 - weekday(term.from)), monday)
  const moved  = (day: Day) => addDays(day, shift)
  const sections = term.sections.map(section => ({
    ...section,
    from:     moved(section.from),
    to:       moved(section.to),
    meetings: section.meetings.map(meeting => ({ ...meeting, from: moved(meeting.from), to: moved(meeting.to) }))
  }))
  const dates = courses?.calendar.terms[term.code]
  return {
    index: {
      built:    now,
      calendar: {
        ...emptyCalendar(),
        terms: { [term.code]: { name: term.name, start: moved(term.from), end: moved(term.to), reading: (dates?.reading ?? []).map(moved), ...dates?.finals && { finals: [moved(dates.finals[0]), moved(dates.finals[1])] as [Day, Day] } } }
      },
      terms:    [{ code: term.code, name: term.name, from: moved(term.from), to: moved(term.to), fetched: now - HOUR, sections: sections.length, file: TERM_FILE }],
      files:    [TERM_FILE]
    },
    file: { code: term.code, sections }
  }
}

/** Answers the courses' index and its one term's file with a term as of now, and gives it, or none where there's none */
export const routeTerm = async (target: Page | BrowserContext, now: number, term?: Parameters<typeof shiftedTerm>[1], week?: number) => {
  const shifted = shiftedTerm(now, term, week)
  if (shifted) {
    await routeNamed(target, "courses", shifted.index)
    await target.route(`**${TERM_FILE}`, route => route.fulfill({ json: shifted.file }))
  }
  return shifted
}

/**
 * The build's menus as of now: each hall's days moved together by whole days so its first is today, its one-off
 * hours with them. The days' files are the build's own, which say nothing of the day
 */
export const shiftedMenus = (now: number): MenusIndex | undefined => {
  if (!menus)
    return
  const moved = <T,>(byDay: Record<Day, T> | undefined) =>
    Object.fromEntries(Object.entries(byDay ?? {}).map(([day, value]) => [addDays(day, daysBetween(menuDay!, localDay(now))), value]))
  return {
    ...menus,
    fetched: now,
    hours:   Object.fromEntries(Object.entries(menus.hours).map(([hall, hours]) => [hall, { ...hours, ...hours.special && { special: moved(hours.special) } }])),
    days:    Object.fromEntries(Object.entries(menus.days).map(([hall, days]) => [hall, moved(days)]))
  } as MenusIndex
}

export const routeMenus = async (target: Page | BrowserContext, now: number) => {
  const shifted = shiftedMenus(now)
  if (shifted)
    await routeNamed(target, "menus", shifted)
  return shifted
}

/**
 * A laundry room's machines as the Worker answers them (/api/laundry/rooms/:id), as of now: washers 1 and 2 free
 * and running with 20 minutes left, dryers 3 and 4 done ten minutes ago and out of order, each last heard from a
 * minute ago, or the machines given, each `ago` ms since its last report
 */
export const shiftedRoom = (now: number, room: string, given?: readonly (Partial<Machine> & { ago?: number })[]): RoomLive => {
  const usual: (Partial<Machine> & { ago?: number })[] = [
    { kind: "washer", status: "free",    raw: "AVAILABLE" },
    { kind: "washer", status: "running", raw: "IN_USE", remaining: 20 * 60 },
    { kind: "dryer",  status: "done",    raw: "COMPLETE", ago: 10 * 60_000 },
    { kind: "dryer",  status: "out",     raw: "OUT_OF_ORDER" }
  ]
  return {
    at:       now - 30_000,
    isStale:  false,
    history:  {},
    machines: (given ?? usual).map(({ ago = 60_000, ...machine }, i) => ({ id: `${room}-${i + 1}`, room, number: String(i + 1), kind: "washer", model: "Test", status: "free", raw: "AVAILABLE", remaining: 0, ...machine, at: now - ago }))
  }
}

/**
 * Answers every laundry room's machines with `shiftedRoom`'s, each as of the moment it's asked: by `now`, so a page
 * whose clock is skewed or faked is answered on its own clock (`() => Date.now() + skew`)
 */
export const routeRooms = (target: Page | BrowserContext, now: () => number = Date.now, given?: Parameters<typeof shiftedRoom>[2]) =>
  target.route(/\/api\/laundry\/rooms\/[^/?]+/, route => route.fulfill({ json: shiftedRoom(now(), decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!), given) }))

//#endregion
