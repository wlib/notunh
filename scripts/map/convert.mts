// GTFS tables -> the compact FeedData the app loads

import { parse as parseCsv } from "csv-parse/sync"
import { ColorSpace, contrastWCAG21, parse, sRGB } from "colorjs.io/fn"
import { simplify } from "../../src/geo/lines.mts"
import { type Coordinates, type Meters, angleBetween, distance, frame } from "../../src/geo/projection.mts"
import type { FeedData, Route, Service, Stop, Trip } from "../../src/transit/feed.mts"
import type { Day } from "../../src/shared/time.mts"

ColorSpace.register(sRGB)

export type Row = Record<string, string>

/** A GTFS table's rows, by column name */
export const parseTable = (text: string): Row[] =>
  parseCsv(text, {
    columns: true,
    bom: true,
    trim: true,
    skip_empty_lines: true,
    skip_records_with_empty_values: true,
    relax_column_count: true
  })

export const parseTime = (time: string) => {
  if (!time)
    return undefined
  const [h, m, s] = time.split(":").map(Number)
  return h * 3600 + m * 60 + s
}

/**
 * Fills in missing times (non-timepoints) proportionally to distance travelled between known ones.
 * Leading and trailing gaps copy the nearest known time
 */
export const interpolateTimes = (known: (number | undefined)[], along: number[]) => {
  const times = known.slice()
  const knownPositions = known.flatMap((time, i) => time === undefined ? [] : [i])
  if (!knownPositions.length)
    return times.map(() => 0)

  for (let i = 0; i < knownPositions[0]; i++)
    times[i] = known[knownPositions[0]]
  for (let i = knownPositions.at(-1)! + 1; i < times.length; i++)
    times[i] = known[knownPositions.at(-1)!]

  for (let k = 0; k + 1 < knownPositions.length; k++) {
    const a = knownPositions[k]
    const b = knownPositions[k + 1]
    const span = along[b] - along[a]
    for (let j = a + 1; j < b; j++) {
      const fraction = span ? (along[j] - along[a]) / span : (j - a) / (b - a)
      times[j] = Math.round(known[a]! + fraction * (known[b]! - known[a]!))
    }
  }
  return times as number[]
}

/** GTFS's text color, unless it isn't readable on the route color as small text (WCAG 2.1 AA), then black or white */
export const readableText = (color: string, text: string) => {
  const background = parse(color)
  const contrast = (foreground: string) => contrastWCAG21(background, parse(foreground))
  return (
    contrast(text) >= 4.5                     ? text :
    contrast("#000000") > contrast("#ffffff") ? "#000000" :
                                                "#ffffff"
  )
}

// Degrees to about a meter for stops, and a decimeter for shapes, finer than the curves drawn along them
const round = (x: number, digits = 5) => Math.round(x * 10 ** digits) / 10 ** digits

// Shapes are traced from GPS, wobbling a meter or two either way every 10 m or so. That draws as a jagged line and
// turns buses at every wobble. Wobbles within WOBBLE are dropped, then each corner left is rounded off over up to
// CORNER either side of it, so a straight street stays straight however far apart its points are
const WOBBLE = 4    // m
const CORNER = 15   // m, about a bus's turning radius
const TURN_STEP = 6 // degrees a rounded corner turns between the points drawn along it
const MIN_STEP = 2  // m, unless they'd be closer than this, as rounding would then turn them more

const length = (p: Meters, q: Meters) => Math.hypot(q[0] - p[0], q[1] - p[1])
const heading = (p: Meters, q: Meters) => Math.atan2(q[0] - p[0], q[1] - p[1]) * 180 / Math.PI

/** The point some meters from p toward q */
const toward = (p: Meters, q: Meters, meters: number): Meters => {
  const t = meters / length(p, q)
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]
}

/** A shape with its GPS wobble dropped and its corners rounded, with a point every few degrees of turning */
export const smoothShape = (shape: Coordinates[]) => {
  const { toMeters, toCoordinates } = frame(shape[0])
  const points = simplify(shape, WOBBLE).map(toMeters)
  const smooth: Meters[] = [points[0]]
  for (let i = 1; i + 1 < points.length; i++) {
    const [a, corner, b] = [points[i - 1], points[i], points[i + 1]]
    // Up to halfway along each side, so neighboring corners meet at most, each curve leaving along the side
    const cut = Math.min(CORNER, length(a, corner) / 2, length(corner, b) / 2)
    const [start, end] = [toward(corner, a, cut), toward(corner, b, cut)]
    const steps = Math.max(1, Math.min(
      Math.ceil(angleBetween(heading(a, corner), heading(corner, b)) / TURN_STEP),
      Math.floor(2 * cut / MIN_STEP)
    ))
    // A quadratic Bézier with the corner as its control point
    for (let step = 0; step <= steps; step++) {
      const t = step / steps
      const [u, v, w] = [(1 - t) ** 2, 2 * (1 - t) * t, t ** 2]
      smooth.push([u * start[0] + v * corner[0] + w * end[0], u * start[1] + v * corner[1] + w * end[1]])
    }
  }
  if (points.length > 1)
    smooth.push(points.at(-1)!)
  // Two corners cut to meet halfway along a short side both put a point there, and points much closer than a meter
  // would round to one
  const isEnd = (i: number) => i === 0 || i === smooth.length - 1
  return smooth.filter((point, i) => isEnd(i) || length(point, smooth[i - 1]) > 0.5).map(toCoordinates)
}

/** Where buses don't do what the timetable says: on a route, at a stop, from a service day's time on, in seconds */
export type Correction = { route: string, stop: string, from: number, pickup?: false, dropOff?: false }

// The Evening and Weekend Connectors' last loop of the night, due at West Edge after midnight, ends in the yard beside
// 10 West Edge Drive, where the bus parks, rather than at the Lodges. Of 45 such Evening loops in Umo's fixes from Oct 7
// to Nov 20, 2026 (the observations releases), 10 went on to West Edge Lot and 4 to the Lodges, against 482 and 485 of
// the 487 loops before each bus's last; of 12 Weekend loops to Nov 22, 2 and 4, against 438 and 437 of 440. UNH's
// schedule says the Evening Connector runs 7 PM to midnight (unh.edu/transportation/evening-connector). So nobody gets
// on at 10 West Edge Drive, from where the bus goes no further, or at West Edge Lot, nor off beyond
export const CORRECTIONS: Correction[] = ["Evening", "Weekend"].flatMap(route => [
  { route, stop: "173", from: 24 * 3600, pickup: false },
  { route, stop: "169", from: 24 * 3600, pickup: false, dropOff: false },
  { route, stop: "181", from: 24 * 3600, dropOff: false }
] satisfies Correction[])

/**
 * Where the calendar of one version of the timetable has a service running on other days than UNH says it does: the
 * service's last day, and days it runs or doesn't whatever the rest says
 */
export type DateCorrection = { version: string, service: string, end?: Day, added?: Day[], removed?: Day[] }

// UNH's service dates for 2026-2027 (unh.edu/transportation/buses-shuttles/wildcat-transit-routes-stops/
// service-date-exceptions and campus-connector-routes-stops/service-date-exceptions, read Dec 17, 2026) have the fall
// semester's full service to Dec 22, reduced service on Dec 23, and no service from Dec 24 to Jan 1. The timetable's
// calendar (feed version fall_winter_26) ends the full service on Dec 15 and the Sunday service on Dec 13, has no
// service on Dec 23, and has the reduced service on Christmas Day instead
export const DATE_CORRECTIONS: DateCorrection[] = [
  { version: "fall_winter_26", service: "Full Service", end: "2026-12-22" },
  { version: "fall_winter_26", service: "Sunday Service", end: "2026-12-20" },
  { version: "fall_winter_26", service: "Reduced Service", added: ["2026-12-23"], removed: ["2026-12-25"] }
]

const DAY_COLUMNS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]

/** GTFS's YYYYMMDD as a Day, or "" for none */
const dayOf = (date = "") =>
  date.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3")

export const convert = (table: (name: string) => Row[], corrections = CORRECTIONS, dates = DATE_CORRECTIONS): FeedData => {
  const [feedInfo] = table("feed_info.txt")

  const routes: Route[] = table("routes.txt").map(route => {
    const color = route.route_color || "555555"
    return {
      id:    route.route_id,
      name:  route.route_short_name || route.route_long_name,
      long:  route.route_long_name,
      color: "#" + color,
      text:  readableText("#" + color, "#" + (route.route_text_color || "FFFFFF"))
    }
  })

  const services: Record<string, Service> = {}
  for (const service of table("calendar.txt"))
    services[service.service_id] = {
      days: DAY_COLUMNS.reduce((days, day, i) => days | (service[day] === "1" ? 1 << i : 0), 0),
      start: dayOf(service.start_date),
      end:   dayOf(service.end_date),
      added:   [],
      removed: []
    }
  for (const exception of table("calendar_dates.txt")) {
    const service = services[exception.service_id] ??= { days: 0, start: "", end: "", added: [], removed: [] }
    if (exception.exception_type === "1")
      service.added.push(dayOf(exception.date))
    else
      service.removed.push(dayOf(exception.date))
  }
  // Only in the version of the timetable each was made for, so one UNH has since fixed or replaced is left as it is
  for (const { version, service: id, end, added = [], removed = [] } of dates) {
    const service = services[id]
    if (version !== feedInfo?.feed_version || !service)
      continue
    service.end = end ?? service.end
    service.added   = [...new Set(service.added).difference(new Set(removed)).union(new Set(added))]
    service.removed = [...new Set(service.removed).difference(new Set(added)).union(new Set(removed))]
  }

  const stopTimesByTrip = Map.groupBy(table("stop_times.txt"), stopTime => stopTime.trip_id)
  for (const stopTimes of stopTimesByTrip.values())
    stopTimes.sort((a, b) => +a.stop_sequence - +b.stop_sequence)

  // Only the stops some trip visits
  const visited = new Set(stopTimesByTrip.values().flatMap(stopTimes => stopTimes.map(stopTime => stopTime.stop_id)))
  const stops: Stop[] = table("stops.txt")
    .filter(stop => visited.has(stop.stop_id))
    .map(stop => ({
      id:   stop.stop_id,
      name: stop.stop_name.replace(/\s+/g, " "),
      lat:  round(+stop.stop_lat),
      lon:  round(+stop.stop_lon)
    }))
  const stopIndex = new Map(stops.map((stop, i) => [stop.id, i]))

  const trips: Trip[] = table("trips.txt").map(trip => {
    const stopTimes = stopTimesByTrip.get(trip.trip_id) ?? []
    const tripStops = stopTimes.map(stopTime => stopIndex.get(stopTime.stop_id)!)
    const last = stopTimes.length - 1

    const along = [0]
    for (let i = 1; i < tripStops.length; i++)
      along.push(along[i - 1] + distance(stops[tripStops[i - 1]], stops[tripStops[i]]))
    // A stop's departure, or its arrival where that's all it has, and the other way round
    const times = interpolateTimes(stopTimes.map(stopTime => parseTime(stopTime.departure_time || stopTime.arrival_time)), along)
    const arrivals = interpolateTimes(stopTimes.map(stopTime => parseTime(stopTime.arrival_time || stopTime.departure_time)), along)
    // Stops where nobody can get on, before the last, and where nobody can get off, after the first, as the feed or a
    // correction says. Pickup at the last stop and drop-off at the first never happen anyway
    const positions = (column: string, rule: "pickup" | "dropOff", isMeaningful: (i: number) => boolean) =>
      stopTimes.flatMap((stopTime, i) => {
        const isCorrected = corrections.some(correction =>
          correction[rule] === false &&
          correction.route === trip.route_id &&
          correction.stop === stopTime.stop_id &&
          times[i] >= correction.from
        )
        return (stopTime[column] === "1" || isCorrected) && isMeaningful(i) ? [i] : []
      })
    const noPickup = positions("pickup_type", "pickup", i => i < last)
    const noDropOff = positions("drop_off_type", "dropOff", i => i > 0)

    return {
      id:       trip.trip_id,
      route:    trip.route_id,
      service:  trip.service_id,
      headsign: trip.trip_headsign,
      shape:    trip.shape_id,
      stops:    tripStops,
      times,
      ...arrivals.some((arrival, i) => arrival !== times[i]) ? { arrivals } : {},
      ...noPickup.length ? { noPickup } : {},
      ...noDropOff.length ? { noDropOff } : {},
      timepoints: stopTimes.flatMap((stopTime, i) => stopTime.timepoint === "1" ? [i] : []),
      ...trip.block_id ? { block: trip.block_id } : {}
    }
  })

  const shapes: Record<string, [number, number][]> = {}
  for (const [id, points] of Map.groupBy(table("shapes.txt"), point => point.shape_id))
    shapes[id] = smoothShape(
      points
        .sort((a, b) => +a.shape_pt_sequence - +b.shape_pt_sequence)
        .map((point): Coordinates => [+point.shape_pt_lon, +point.shape_pt_lat])
    ).map(([lon, lat]) => [round(lon, 6), round(lat, 6)])

  return {
    version: feedInfo?.feed_version ?? "",
    start:   dayOf(feedInfo?.feed_start_date),
    end:     dayOf(feedInfo?.feed_end_date),
    routes,
    stops,
    services,
    trips,
    shapes
  }
}
