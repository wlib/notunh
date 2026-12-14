// The static schedule, converted from GTFS by scripts/map/convert.mts

import * as v from "valibot"
import { arrayOf, objectOf, readJson, usable } from "../shared/json.mts"
import { format } from "../shared/format.mts"
import { Day, HOUR, addDays, localDay, offsetAt, weekday } from "../shared/time.mts"

export type Route = {
  id:    string,
  name:  string,
  long:  string,
  color: string,
  /** Readable on color: GTFS's route_text_color unless it has too little contrast */
  text:  string
}

export type Stop = {
  id:   string,
  name: string,
  lat:  number,
  lon:  number
}

export type Service = {
  /** Bitmask of weekdays, Monday = 1 << 0 */
  days:    number,
  /** The first and last days it runs, or "" for a service that only runs on added days */
  start:   Day,
  end:     Day,
  added:   Day[],
  removed: Day[]
}

export type Trip = {
  id:       string,
  route:    string,
  service:  string,
  headsign: string,
  shape:    string,
  /** Indices into FeedData.stops */
  stops:    number[],
  /** Seconds since the start of the service day that the bus leaves each stop, aligned with stops */
  times:    number[],
  /** When it gets to each stop, only for trips that get to some stop before they leave it */
  arrivals?: number[],
  /** Positions in stops where nobody can get on, and where nobody can get off, like "Arrivals Only" stops */
  noPickup?:  number[],
  noDropOff?: number[],
  /** Positions in stops where the bus waits for its scheduled time before going on, which the connectors don't */
  timepoints: number[],
  /** The GTFS block: the trips one bus runs in a day, in order of their times, which it goes on into from one to the next */
  block?:   string
}

/**
 * A trip, by the fields every page reads of every trip, the rest taken on trust, so one missing any is left out
 * rather than thrown on where it's read
 */
const FitTrip = v.looseObject({
  id:         v.string(),
  route:      v.string(),
  service:    v.string(),
  headsign:   v.string(),
  shape:      v.string(),
  stops:      arrayOf<number>(),
  times:      arrayOf<number>(),
  timepoints: arrayOf<number>()
}) as v.GenericSchema<unknown, Trip>

/** The JSON written at build time, by its version and the days it runs, its contents taken on trust but its trips' */
export const FeedData = v.object({
  version:  v.string(),
  start:    Day,
  end:      Day,
  routes:   arrayOf<Route>(),
  stops:    arrayOf<Stop>(),
  services: objectOf<Record<string, Service>>(),
  trips:    usable(FitTrip),
  shapes:   objectOf<Record<string, [number, number][]>>()
})
export type FeedData = v.InferOutput<typeof FeedData>

export type Feed = FeedData & {
  routesById: ReadonlyMap<string, Route>
}

/** A route's short name, or the capitals of its id, like "WE" for WestEdge */
export const routeLabel = (route: Route) =>
  route.name.length <= 3
    ? route.name
    : route.id.match(/[A-Z]/g)?.join("") ?? route.id[0]

/**
 * A stop's name as riders are told it, without GTFS's "Arrivals Only", which says only that nobody gets on there, as
 * the trips' noPickup already do
 */
export const riderName = (name: string) =>
  name.replace(/[\s(–-]*\barrivals only\b\)?\s*$/i, "")

/** A timetable as read: its stops named for riders, and its routes by id */
export const withIndexes = (data: FeedData): Feed => ({
  ...data,
  stops:      data.stops.map(stop => ({ ...stop, name: riderName(stop.name) })),
  routesById: new Map(data.routes.map(route => [route.id, route]))
})

/** Whether a day is past the timetable's last, so its having no buses then says nothing of whether buses run */
export const hasEnded = (feed: Pick<FeedData, "end">, day: Day) =>
  day > feed.end

/** The timetable a page loads, read as its format says (src/shared/format.mts): its own version is the timetable's */
export const loadFeed = (response: Response) =>
  readJson(response, format(FeedData)).then(withIndexes)

/** Seconds into the service day a trip gets to a stop, which is when it leaves unless it waits there */
export const arrivalTime = (trip: Trip, position: number) =>
  (trip.arrivals ?? trip.times)[position]

/** Whether anyone can get on at a position of a trip, which nobody can at its last stop */
export const canBoard = (trip: Trip, position: number) =>
  position + 1 < trip.stops.length && !trip.noPickup?.includes(position)

/** Whether anyone can get off at a position of a trip, which nobody can at its first stop */
export const canAlight = (trip: Trip, position: number) =>
  position > 0 && !trip.noDropOff?.includes(position)

/** The stops somebody can get on a bus at */
export const boardableStops = (feed: FeedData) =>
  new Set(feed.trips.flatMap(trip => trip.stops.filter((_, position) => canBoard(trip, position))))

/**
 * GTFS times count from "noon minus 12h" so they stay correct across DST changes
 * @returns epoch milliseconds that the service day's times are relative to
 */
export const serviceDayStart = (day: Day) => {
  const noon = Date.parse(`${day}T12:00:00Z`)
  return noon - offsetAt(noon) - 12 * HOUR
}

/**
 * The service days that may run a trip in a span: the day before it starts, whose trips run past midnight, each day
 * of it, and the day after where that's begun by the span's end, as the day the clocks spring forward starts at 11 PM
 */
const serviceDays = (from: number, to: number) => {
  const last = localDay(to)
  const days: Day[] = []
  for (let day = addDays(localDay(from), -1); day <= last; day = addDays(day, 1))
    days.push(day)
  const tomorrow = addDays(last, 1)
  if (serviceDayStart(tomorrow) <= to)
    days.push(tomorrow)
  return days
}

/** Epoch seconds a trip's times count from, on whichever service day running it is nearest a time */
export const tripBase = (feed: Pick<FeedData, "services">, trip: Trip, at: number) => {
  const offset = (base: number) =>
    Math.max(0, base + trip.times[0] - at, at - base - trip.times.at(-1)!)
  return serviceDays(at * 1000, at * 1000)
    .filter(day => isServiceActive(feed.services[trip.service], day))
    .map(day => serviceDayStart(day) / 1000)
    .sort((a, b) => offset(a) - offset(b)).at(0)
}

/**
 * Every bus the timetable has leaving a stop, by its index, from one instant up to another, soonest first, each with
 * its trip and when it leaves in epoch ms. Only where someone can get on, on whichever service day runs it
 */
export const scheduledFrom = (feed: Pick<FeedData, "trips" | "services">, stop: number, from: number, to: number) => {
  const departures: { trip: Trip, at: number }[] = []
  for (const day of serviceDays(from, to)) {
    const base = serviceDayStart(day)
    for (const trip of feed.trips)
      if (isServiceActive(feed.services[trip.service], day))
        trip.stops.forEach((at, position) => {
          const leaves = base + trip.times[position] * 1000
          if (at === stop && canBoard(trip, position) && leaves >= from && leaves < to)
            departures.push({ trip, at: leaves })
        })
  }
  return departures.sort((a, b) => a.at - b.at)
}

export const isServiceActive = (service: Service | undefined, day: Day) => {
  if (!service || service.removed.includes(day))
    return false
  if (service.added.includes(day))
    return true

  return (
    day >= service.start &&
    day <= service.end &&
    (service.days & (1 << weekday(day))) !== 0
  )
}

