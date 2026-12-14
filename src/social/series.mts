// What happens again and again, told once: a club's weekly meeting, a Campus Rec class, a sport club's practices, a
// curated series. Each event of one is a session of a series, known by a key read from its id or its link, so a list
// folds what recurs under what's on once, an activity is followed by its key (saves.mts), and the directory lists each
// with when it meets and what's next. A game, a talk, a booking or a person's own event is no series. Pure

import type { Event, Org } from "./event.mts"
import { slugIn, slugOf } from "./curated.mts"
import { isPractice } from "./sport.mts"
import { getOrCreate, groupBy } from "../shared/group.mts"
import { type Day, addDays, localDay, localMinutes, weekday } from "../shared/time.mts"

export type Kind = "club" | "rec" | "practice" | "curated"

export type SeriesOf = { key: string, kind: Kind, name: string }

/** A club's meeting, as Wildcat Link's clubs say: presence:<club>/meeting/<day> */
const MEETING = /^presence:(.+)\/meeting\/\d{4}-\d\d-\d\d$/

/** A Campus Rec program on Fusion, by its page, which each of its sessions links to */
const PROGRAM = /[?&]courseId=([\w-]+)/

/** A skating session on the rink's calendar (sources.mts), which links no program page */
const RINK = /^rec:rink-\d+$/

/** A sport club, by its events page */
const CLUB = /\/club\/(\d+)\//

/** The series an event is a session of, or none for a one-off, a sport club's game among them */
export const seriesOf = (event: Pick<Event, "id" | "source" | "url" | "title" | "programName">): SeriesOf | undefined => {
  const club = event.id.match(MEETING)?.[1]
  if (club)
    return { key: `presence:${club}`, kind: "club", name: event.title.replace(/ meeting$/, "") }
  // A Campus Rec program by its page on Fusion, named as the program is, as its sessions may each have a title of
  // their own (HOME-15), its skating by its name
  const program = event.source !== "rec" ? undefined : RINK.test(event.id) ? slugOf(event.title) : event.url.match(PROGRAM)?.[1]
  if (program)
    return { key: `rec:${program}`, kind: "rec", name: event.programName ?? event.title }
  const team = event.source === "dserec" && isPractice(event) ? event.url.match(CLUB)?.[1] : undefined
  if (team)
    return { key: `dserec:${team}`, kind: "practice", name: event.title.split(":")[0] }
  const slug = event.source === "curated" ? slugIn(event.id) : undefined
  if (slug)
    return { key: `curated:${slug}`, kind: "curated", name: event.title }
}

export const INTERESTS = ["Fitness", "Sports", "Arts", "Culture & faith", "Academic & career", "Service & advocacy", "Hobbies", "Greek life", "Halls & government", "Other"] as const
export type Interest = typeof INTERESTS[number]

/** Wildcat Link's categories, as its clubs are tagged, each as the interest it is */
const CATEGORIES: Record<string, Interest> = {
  "Arts & Performance":                                         "Arts",
  "Media & Publications":                                       "Arts",
  "Culture & Identity":                                         "Culture & faith",
  "Religious & Spiritual":                                      "Culture & faith",
  "Academic & Career":                                          "Academic & career",
  "CEPS":                                                       "Academic & career",
  "Graduate":                                                   "Academic & career",
  "Professional Fraternities and Sororities & Honor Societies": "Academic & career",
  "Community Service":                                          "Service & advocacy",
  "Activism, Advocacy, & Political":                            "Service & advocacy",
  "Sport Clubs":                                                "Sports",
  "Recreational Sport Club":                                    "Sports",
  "Special Interest":                                           "Hobbies",
  "Social Fraternities & Sororities":                           "Greek life",
  "Residence Hall Councils":                                    "Halls & government",
  "Student Governance":                                         "Halls & government"
}

/** Words of a name, for a series no club's categories say: Campus Rec's classes, sport clubs' practices, UNH's pages */
const WORDS: [Interest, RegExp][] = [
  ["Sports",          /hockey|soccer|volleyball|softball|baseball|tennis|rugby|lacrosse|\bski|judo|woodsmen|climb|skat|puck|ultimate|frisbee|fencing|sailing|rowing|karate|boxing|wrestling|basketball|swim/i],
  ["Fitness",         /yoga|pilates|barre|zumba|cycling|cardio|kickboxing|hiit|strength|core\b|pump|spin|bootcamp|aqua|fitness/i],
  ["Arts",            /danc|music|band|choir|cappella|improv|comedy|theat|film|\bart|orchestra|jazz/i],
  ["Culture & faith", /conversation|tea hour|caf[eé]|language|cultur/i]
]

/** Each kind's interest where neither its club's categories nor its name says one */
const BY_KIND: Record<Kind, Interest> = { club: "Other", rec: "Fitness", practice: "Sports", curated: "Culture & faith" }

export const interestOf = ({ kind, name }: SeriesOf, categories: readonly string[] = []): Interest =>
  categories.map(category => CATEGORIES[category]).find(Boolean) ?? WORDS.find(([, words]) => words.test(name))?.[0] ?? BY_KIND[kind]

export type Join = "drop-in" | "sign-up" | "team" | "ask"

/** How to join, as far as the data says: a Campus Rec class with spots is signed up for, and a club is its organizer's to say */
export const joinOf = (kind: Kind, sessions: readonly Pick<Event, "left">[]): Join =>
  kind === "curated"  ? "drop-in" :
  kind === "practice" ? "team" :
  kind === "club"     ? "ask" :
  sessions.some(({ left }) => left !== undefined) ? "sign-up" : "drop-in"

const HOSTS: Record<Kind, string> = { club: "Wildcat Link club", rec: "Campus Recreation", practice: "UNH Club Sports", curated: "UNH's website" }

/** An activity as the directory lists it */
export type Listing = SeriesOf & {
  interest: Interest
  join:     Join
  host:     string
  url:      string
  place?:   string
  where:    string
  /** Weekdays it meets on, 0 for Monday */
  days:     number[]
  /** How many times of day it starts at, so one at many is said to vary */
  times:    number
  /** Its sessions still to come, soonest first; none for a club that's posted no time to meet */
  sessions: Event[]
  /** What its club's page says of meeting, as words */
  meets?:   string
}

const patternOf = (sessions: readonly Pick<Event, "start">[]) => ({
  days:  [...new Set(sessions.map(({ start }) => weekday(localDay(start))))].sort(),
  times: new Set(sessions.map(({ start }) => localMinutes(start))).size
})

/** The week a day is in, by its Monday, so sessions in two weeks are a series and two days in one aren't */
const weekOf = (day: Day) =>
  addDays(day, -weekday(day))

/**
 * A session on a Campus Rec program's calendar, as its weekly classes are scheduled, told by its appointment's id and
 * start (`fromRecInstances`, src/social/sources.mts), where a trip or a course offered once is its offering's id alone
 */
const CALENDARED = /^rec:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d{12}$/

/**
 * Whether a series' sessions make it recur, by its source's own word where it gives one, however few sessions a term's
 * last week has left: a club's meeting, as its page says it's weekly, a curated series, by its rule, and a Campus Rec
 * program on Fusion's calendar always do; anything else, a trip offered on two days among them, once it's on in two
 * weeks or more, so two days of one fair aren't a series to browse
 */
export const recurs = (kind: Kind, sessions: readonly Pick<Event, "id" | "start">[]) =>
  kind === "club" || kind === "curated" || kind === "rec" && sessions.some(({ id }) => CALENDARED.test(id)) ||
  new Set(sessions.map(({ start }) => weekOf(localDay(start)))).size > 1

/**
 * Every activity, by name: each series that recurs with sessions to come, and every other club Wildcat Link lists,
 * with none. The one test of what's an activity: only what's listed here is followed, folded or told once in search
 */
export const directory = (events: readonly Event[], orgs: readonly Org[], now: number): Listing[] => {
  const byKey = new Map(orgs.map(org => [org.key, org]))
  const byName = new Map(orgs.map(org => [org.name.toLocaleLowerCase("en"), org]))
  /** A series' club on Wildcat Link: its meetings' own, or a sport club's of the same name, whose practices are its meetings */
  const orgOf = ({ key, kind, name }: SeriesOf) =>
    byKey.get(key) ?? (kind === "practice" ? byName.get(name.toLocaleLowerCase("en")) : undefined)
  const listed = [...groupBy(events.flatMap(event => {
    const series = seriesOf(event)
    return series ? [{ series, event }] : []
  }), ({ series }) => series.key).values()]
    .flatMap((group): Listing[] => {
      const [{ series }] = group
      const all = group.map(({ event }) => event)
      const sessions = all.filter(event => event.end > now).sort((a, b) => a.start - b.start)
      const org = orgOf(series)
      // A club Wildcat Link lists meets again, as its page says, however few of its practices DSE Rec has listed yet
      if (!sessions.length || !org && !recurs(series.kind, all))
        return []
      const [first] = sessions
      return [{
        ...series, ...org && { name: org.name },
        interest: interestOf(series, org?.categories), join: joinOf(series.kind, sessions), host: HOSTS[series.kind], url: org?.url ?? first.url,
        place: first.place, where: first.where, ...patternOf(sessions), sessions
      }]
    })
  // A club told by its practices isn't listed again as one that's posted no meeting
  const keys = new Set(listed.flatMap(listing => [listing.key, orgOf(listing)?.key]))
  const unposted = orgs.filter(org => !keys.has(org.key)).map((org): Listing => {
    const series: SeriesOf = { key: org.key, kind: "club", name: org.name }
    return { ...series, interest: interestOf(series, org.categories), join: "ask", host: HOSTS.club, url: org.url, where: org.where ?? "", days: [], times: 0, sessions: [], ...org.meets && { meets: org.meets } }
  })
  return [...listed, ...unposted].sort((a, b) => a.name.localeCompare(b.name, "en"))
}

/**
 * What a list folds into one line that opens, in the order they're listed where their next start together, practices
 * last
 */
export const FOLDS = ["club", "rec", "practice"] as const
export type FoldKind = typeof FOLDS[number]

/** A fold's events as listed, and the one it's told by: the next to start, else the one on, else the first */
export type Fold<E extends Event = Event> = { fold: FoldKind, events: E[], next: E }

/**
 * A list's rows and folds as of an instant: one-offs, curated sessions and what's yours as rows, then each kind of
 * what recurs as one fold, the fold whose next starts sooner first and practices last. A practice always folds, a
 * series' or not, as it's not for going to. Nothing is dropped
 */
export const folded = <E extends Event>(events: readonly E[], isRecurring: (key: string) => boolean, isYours: (event: E) => boolean, now: number) => {
  const foldOf = (event: E): FoldKind | undefined => {
    if (isYours(event))
      return
    const series = seriesOf(event)
    if (isPractice(event))
      return "practice"
    if (series && series.kind !== "curated" && series.kind !== "practice" && isRecurring(series.key))
      return series.kind
  }
  const rows: E[] = []
  const folds = new Map<FoldKind, E[]>()
  for (const event of events) {
    const fold = foldOf(event)
    if (fold)
      getOrCreate(folds, fold, () => []).push(event)
    else
      rows.push(event)
  }
  return {
    rows,
    folds: FOLDS
      .flatMap((fold): Fold<E>[] => {
        const events = folds.get(fold)
        return events ? [{ fold, events, next: events.find(({ start }) => start >= now) ?? events.find(({ end }) => end > now) ?? events[0] }] : []
      })
      .sort((a, b) => Number(a.fold === "practice") - Number(b.fold === "practice") || a.next.start - b.next.start)
  }
}

/** What of a list is for going to, as a day's count says it: everything but practices */
export const forGoing = <E extends Event>(events: readonly E[]) =>
  events.filter(event => !isPractice(event))

/**
 * What a day leads with where there's room for a few, soonest first: what's yours, then one-offs, then the next of each
 * kind of what recurs, never a practice. Folded as every list is, so a club's meetings never crowd out the rest
 */
export const leadsOf = <E extends Event>(events: readonly E[], isRecurring: (key: string) => boolean, isYours: (event: E) => boolean, now: number, most: number) => {
  const { rows, folds } = folded(events, isRecurring, isYours, now)
  return [...rows.filter(isYours), ...rows.filter(event => !isYours(event)), ...folds.filter(({ fold }) => fold !== "practice").map(({ next }) => next)]
    .slice(0, most)
    .sort((a, b) => a.start - b.start)
}
