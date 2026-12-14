// The one shape everything social is: an event, which is a place, a time window, and a title. Official events are
// events the build makes from UNH's calendars (scripts/map/events.mts); a pin is an event a person makes, kept by the
// Worker (worker/social.mts). The home's week, the map's markers, Directions, the pin page, and sharing all read this
// shape and nothing else of either. Instants are epoch milliseconds
//
// A place is a gazetteer name (src/places/gazetteer.mts), never coordinates: pins are vague by design, at a building
// or a named outdoor place, with the detail in `where` as free text, like "room 164" or "behind the MUB"

import * as v from "valibot"
import type { GazetteerPlace } from "../places/gazetteer.mts"
import type { Place } from "../places/search.mts"
import { distance } from "../geo/projection.mts"
import { CAMPUS } from "../places/durham.mts"
import { ALIASES } from "./aliases.mts"
import { type Day, Day as DaySchema, addDays, dayStart, localDay } from "../shared/time.mts"
import { usable } from "../shared/json.mts"

/** Characters a title, a place's name, and a pin's `where` are kept to, and a description */
export const SHORT = 80
export const LONG = 500

/** Where events come from; a course's are dated class meetings (src/courses/course.mts), never in events.json */
export const SOURCES = ["presence", "25live", "athletics", "dserec", "rec", "curated", "pin", "course"] as const
export type Source = typeof SOURCES[number]

/** The calendars official events come from, each as a page names it, and who runs its events where that's one body, which a club's own on Wildcat Link isn't */
export const CALENDARS: Record<Exclude<Source, "pin" | "course">, { name: string, organizer?: { name: string, url: string } }> = {
  presence:  { name: "Wildcat Link" },
  "25live":  { name: "UNH Events Calendar", organizer: { name: "University of New Hampshire", url: "https://www.unh.edu" } },
  athletics: { name: "UNH Athletics", organizer: { name: "UNH Athletics", url: "https://unhwildcats.com" } },
  dserec:    { name: "UNH Club Sports", organizer: { name: "UNH Club Sports", url: "https://unh.dserec.com/online/clubsports" } },
  rec:       { name: "Campus Rec programs", organizer: { name: "UNH Campus Recreation", url: "https://crec.unh.edu" } },
  curated:   { name: "UNH's website", organizer: { name: "University of New Hampshire", url: "https://www.unh.edu" } }
}

/** The calendar an event is listed on, or none for one made here or a class */
export const calendarOf = ({ source }: Pick<Event, "source">) =>
  source === "pin" || source === "course" ? undefined : CALENDARS[source]

/** Text as it's kept: trimmed, to a length */
export const Text = (max: number) =>
  v.pipe(v.string(), v.trim(), v.maxLength(max))

/**
 * How a game ended, as Athletics posts it once it's final: won, lost or tied, by our score and theirs, with what went
 * past the usual time as written ("OT", "2OT", "OT Shootout"); or for a meet of many teams, the place we came
 */
export const Result = v.variant("outcome", [
  v.object({ outcome: v.picklist(["W", "L", "T"]), us: v.number(), them: v.number(), extra: v.optional(Text(SHORT)) }),
  v.object({ outcome: v.literal("placed"), place: v.number() })
])
export type Result = v.InferOutput<typeof Result>

/** One of UNH's teams' games or meets, as Athletics lists it: the sport, who against, whether in Durham, and how it ended */
export const Game = v.object({
  /** "Women's Ice Hockey" */
  sport:    v.pipe(Text(SHORT), v.minLength(1)),
  /** "Maine", or a meet's name */
  opponent: Text(SHORT),
  /** In Durham */
  home:     v.boolean(),
  /** At neither's: away from Durham, though Athletics says "vs" of it, as of a tournament's game or a meet */
  neutral:  v.optional(v.boolean()),
  result:   v.optional(Result)
})
export type Game = v.InferOutput<typeof Game>

export const Event = v.object({
  /** Unique across sources, like "presence:take-back-the-night-4" or a pin's own id */
  id:      v.pipe(v.string(), v.minLength(1)),
  title:   v.pipe(Text(SHORT), v.minLength(1)),
  start:   v.number(),
  end:     v.number(),
  /** A gazetteer name, or none when the text names nowhere the map knows */
  place:   v.optional(Text(SHORT)),
  /** Where, as written: the room, the lawn, "behind the MUB" */
  where:   Text(SHORT),
  source:  v.picklist(SOURCES),
  /** Where to read more: the source's own page, or a pin's */
  url:     v.string(),
  /** For one to sign up for, as Campus Rec's programs are: how many spots are left, and when signing up closes */
  left:    v.optional(v.number()),
  closes:  v.optional(v.number()),
  /** For a Campus Rec session: its program's name, which its activity is named by, as sessions of one may each have a title (HOME-15) */
  programName: v.optional(Text(SHORT)),
  /** The ids other calendars tell the same thing by, where they do (src/social/sport.mts) */
  also:    v.optional(v.array(v.string())),
  /** For one only a page says, as curated.mts keeps them: the day someone last read the page saying so */
  checked: v.optional(DaySchema),
  /** For a game of UNH's teams, Athletics': who's playing, and once it's over, the result */
  game:    v.optional(Game)
})
export type Event = v.InferOutput<typeof Event>

export const eventById = <E extends Event>(events: readonly E[], id: string) =>
  events.find(event => event.id === id || event.also?.includes(id))

/**
 * A club as Wildcat Link lists it, whether or not it posts a time to meet: its key as its meetings' series is known by
 * (series.mts), its name, its page, the meeting time and place it states, as words, and its categories. Never its
 * description, which names its members, nor who's in it
 */
export const Org = v.object({
  key:   v.pipe(v.string(), v.startsWith("presence:")),
  name:  v.pipe(Text(SHORT), v.minLength(1)),
  url:   v.string(),
  meets: v.optional(Text(SHORT)),
  where: v.optional(Text(SHORT)),
  /** Wildcat Link's own tags for it, "Arts & Performance", which browsing goes by */
  categories: v.optional(v.array(v.string()), [])
})
export type Org = v.InferOutput<typeof Org>

/**
 * The build's events.json: when it was fetched, every event, Wildcat Link's clubs, and Athletics' games home and away,
 * played and in the week to come, each with its game, those of a shape this code doesn't know left out; none from
 * before clubs or games were kept
 */
export const EventsData = v.object({ fetched: v.number(), events: usable(Event), orgs: v.optional(usable(Org), []), games: v.optional(usable(Event), []) })
export type EventsData = v.InferOutput<typeof EventsData>

/** A candidate time of an event whose time is still to pick (marks.mts); its index among the event's times is its id */
export const Time = v.object({ start: v.number(), end: v.number() })
export type Time = v.InferOutput<typeof Time>

/** How many times an event may offer to pick from */
export const MAX_TIMES = 3

/** How many may go to an event with spots, at most */
export const MAX_SPOTS = 99

/**
 * A pin as the Worker answers for it: an event, with its description and standing. One whose time is still to pick
 * has candidate times, each marked by whoever it works for, and its window spans them; once the host sets one, its
 * window is that time, and people may go. Counts, never who
 */
export const Pin = v.object({
  ...Event.entries,
  description: Text(LONG),
  visibility:  v.picklist(["link", "public"]),
  /** The times to pick from, earliest first, or none for an event made with one time */
  times:       v.array(Time),
  /** How many marked each time */
  marks:       v.array(v.number()),
  /** The time the host set, by its index, once set */
  chosen:      v.optional(v.number()),
  /** How many are going, which is none until there's a time */
  going:       v.number(),
  /** How many may go, or no limit */
  spots:       v.optional(v.number()),
  /** What the asking device has to do with it, when it asked as itself: whether it's the host's, going, and the times it marked */
  yours:       v.optional(v.boolean()),
  isGoing:     v.optional(v.boolean()),
  marked:      v.optional(v.array(v.number()))
})
export type Pin = v.InferOutput<typeof Pin>

/** ms past its end an event is still shown and a pin still kept, as people run late */
export const LINGER = 2 * 3_600_000

/** Whether an event is on a Durham day, which may be 23 or 25 hours long, and not long over as of now */
export const isOn = (event: Event, day: string, now: number, days = 1) =>
  event.end + LINGER > now && event.start < dayStart(addDays(day, days)) && event.end >= dayStart(day)

/** The events on today's list as of now, soonest first */
export const today = <E extends Event>(events: readonly E[], now: number) =>
  events.filter(event => isOn(event, localDay(now), now)).sort((a, b) => a.start - b.start)

/** How many days after today a week's list looks: the home's, a place's, and the map's shell's */
export const WEEK = 7

/** How many days from today the public pins are asked for, the most the home's list shows before Later's asked again */
export const PINS_AHEAD = 4 * WEEK

/** A day to come and what's on it, soonest first, as the home's list has the days after today */
export type DayList<E extends Event = Event> = { day: Day, events: E[] }

/**
 * Every day of a run from a first, with nothing on or not, in order, each with its events soonest first: an event over
 * several days is on each, and one long over on none. The week's page and the days the home shows ahead of today
 */
export const daysFrom = <E extends Event>(events: readonly E[], now: number, first: Day, days: number): DayList<E>[] =>
  Array.from({ length: days }, (_, i) => addDays(first, i))
    .map(day => ({ day, events: events.filter(event => isOn(event, day, now)).sort((a, b) => a.start - b.start) }))

/** The days after today that have something on, up to a number of days ahead: a place's week */
export const upcoming = <E extends Event>(events: readonly E[], now: number, days: number): DayList<E>[] =>
  daysFrom(events, now, addDays(localDay(now), 1), days).filter(({ events }) => events.length > 0)

/**
 * The gazetteer place a name means, as a link typed or shared has it: of those by the name, else by it in another
 * case, else by the name it's another for (ALIASES, "MUB"), the nearest the middle of campus, as search picks
 */
export const gazetteerPlaceOf = (gazetteer: readonly GazetteerPlace[], name: string | undefined) => {
  if (name === undefined)
    return undefined
  const lower = name.toLowerCase()
  const aliased = Object.entries(ALIASES).find(([alias]) => alias.toLowerCase() === lower)?.[1]
  const matches: ((place: GazetteerPlace) => boolean)[] = [
    place => place.name === name,
    place => place.name.toLowerCase() === lower,
    place => place.name === aliased
  ]
  return matches.map(matching => gazetteer.filter(matching)).find(found => found.length > 0)
    ?.sort((a, b) => distance({ lon: a.at[0], lat: a.at[1] }, CAMPUS) - distance({ lon: b.at[0], lat: b.at[1] }, CAMPUS))[0]
}

/**
 * Whether a name is a whole campus's, as an event placed "at UNH" is, which says nothing of where on it, whatever else
 * goes by the name: no point to mark, walk to, or plan a way to, as an event with its place to be decided
 */
export const isCampusWide = (gazetteer: readonly GazetteerPlace[], name: string | undefined) =>
  name !== undefined && gazetteer.some(place => place.kind === "university" && place.name.toLowerCase() === name.toLowerCase())

/** That place as a point by name, as the map marks it */
export const placeOf = (gazetteer: readonly GazetteerPlace[], name: string | undefined): Place | undefined => {
  const found = gazetteerPlaceOf(gazetteer, name)
  return found && { lat: found.at[1], lon: found.at[0], name: found.name }
}

/** The names a pin may be at: every gazetteer name once, in order */
export const placeNames = (gazetteer: readonly GazetteerPlace[]) =>
  [...new Set(gazetteer.map(place => place.name))].sort((a, b) => a.localeCompare(b, "en"))

/**
 * Where an event is, its place and where in it, the place said once where the where already names it: whole, "Paul
 * College 215", or by its first word and a room, as the registrar writes a class's, "Kingsbury N343", said with the
 * place's whole name, "Kingsbury Hall N343"
 */
export const whereOf = ({ place, where }: Pick<Event, "place" | "where">) => {
  const room = place && where.match(/^(\S+)\s+(.*\d.*)$/)
  return (
    !place || where.startsWith(place)       ? where :
    room && place.split(" ")[0] === room[1] ? `${place} ${room[2]}` :
                                              [place, where].filter(Boolean).join(" · ")
  ) || "Place to be decided"
}

/**
 * A pin's id as the device that made it made it, which no official event's is, as each of theirs names its calendar,
 * "25live:…" (scripts/map/events.mts)
 */
export const PIN_ID = /^[\w-]{16,64}$/

/** Whether an id could be a pin's, which the Worker is asked for, as no list need have it */
export const isPinId = (id: string) =>
  PIN_ID.test(id)

/** A pin's page */
export const pinPath = (id: string) =>
  `/p/${encodeURIComponent(id)}`

