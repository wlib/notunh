// What the camera's, the trips' and the buses' specs share: a timetable of their own making that runs every day, so
// no spec depends on which day it is or on what the build's timetable has; the clock set to a time of today; Umo
// answered with buses made from a timetable, each where its trip has it and as late as asked; and a trip planned
// between two places as a person plans one.
//
//   const feed = lines()                                    // seven stops round Thompson Hall, five routes
//   const at = todayAt(9, 50)
//   await page.clock.install({ time: at })
//   await routeFeed(page, feed)
//   const umo = await routeUmo(page)                        // no buses out, until umo.buses = [...]
//   await open(page, fixture.origin, "/map/directions")
//   await planTrip(page, NORTH, SOUTH)
//   await advance(page, 5 * 60_000)                         // in 15 s steps, as the app's clock ticks
//
// Service workers are blocked in every spec that uses these (`test.use({ ...phone, serviceWorkers: "block" })`), as
// a route answers nothing once one's in control

import type { Page, Route } from "@playwright/test"
import type { FeedData, Trip } from "../../../src/transit/feed.mts"
import { lineOf, positionsOf } from "../../../src/transit/shapes.mts"
import { serviceDayStart, withIndexes } from "../../../src/transit/feed.mts"
import type { StopPredictions, Vehicle } from "../../../src/transit/observations/umo.mts"
import { pointAt } from "../../../src/geo/lines.mts"
import { HOUR, localDay } from "../../../src/shared/time.mts"
import { recordedData } from "../../map/fixtures/recording.mts"
import { type Fixture, open } from "../fixture.mts"
import { expect } from "../support/contexts.mts"
import { directions } from "../support/app.mts"
import { named, patternOf } from "../support/data.mts"
import type { GazetteerPlace } from "../../../src/places/gazetteer.mts"

/** Epoch ms of a time of today's service day on Durham's clock, as a timetable counts it, whatever today is */
export const todayAt = (hours: number, minutes = 0, now = Date.now()) =>
  serviceDayStart(localDay(now)) + hours * HOUR + minutes * 60_000

/** A service that runs every day there is */
const DAILY = { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] }

export type Stop = FeedData["stops"][number]

// Seven stops of our own, named as nothing in any gazetteer is, so a search for one finds it alone. North and South
// are 2.2 km apart; Midway is beside Thompson Hall, where the device stands; West is a ten-minute walk from Midway,
// and Near two minutes; and Far is in Dover, 9 km off, further than anyone walks
export const NORTH:  Stop = { id: "T1", name: "Northgate Test Stop", lat: 43.1461, lon: -70.9336 }
export const MIDWAY: Stop = { id: "T2", name: "Midway Test Stop",    lat: 43.1361, lon: -70.9330 }
export const SOUTH:  Stop = { id: "T3", name: "Southgate Test Stop", lat: 43.1261, lon: -70.9336 }
export const EAST:   Stop = { id: "T4", name: "Eastgate Test Stop",  lat: 43.1361, lon: -70.9136 }
export const WEST:   Stop = { id: "T5", name: "Westgate Test Stop",  lat: 43.1361, lon: -70.9430 }
export const FAR:    Stop = { id: "T6", name: "Faraway Test Stop",   lat: 43.1980, lon: -70.8781 }
export const NEAR:   Stop = { id: "T7", name: "Nearby Test Stop",    lat: 43.1361, lon: -70.9312 }

const STOPS = [NORTH, MIDWAY, SOUTH, EAST, WEST, FAR, NEAR]

/** A route's trips along some stops: one every `every` minutes from `first` to `last`, hours into the day, `leg` minutes from each stop to the next */
export type Line = { route: string, stops: Stop[], first: number, last: number, every: number, leg?: number, headsign?: string, isTimed?: boolean }

const tripsOf = ({ route, stops, first, last, every, leg = 4, headsign = `To ${stops.at(-1)!.name}`, isTimed = true }: Line, n: number): Trip[] =>
  Array.from({ length: Math.floor((last - first) * 60 / every) + 1 }, (_, i) => ({
    id:         `${route}-${n}_T${String(i + 1).padStart(2, "0")}`,
    route,
    service:    "Daily",
    headsign,
    shape:      `${route}-${n}`,
    stops:      stops.map(stop => STOPS.indexOf(stop)),
    times:      stops.map((_, position) => Math.round(first * 60 + i * every + position * leg) * 60),
    // A route that keeps to its timetable waits at its first stop for its time; one that runs by headway has none
    timepoints: isTimed ? [0] : []
  }))

/** A timetable of the test stops with these lines' trips, each line's shape the straight way between its stops */
export const feedOf = (given: Line[]): FeedData => ({
  version:  "test",
  start:    DAILY.start,
  end:      DAILY.end,
  routes:   [...new Set(given.map(({ route }) => route))].map((id, i) => ({ id, name: id, long: `Test ${id} Line`, color: ["#0b5cad", "#ad0b5c", "#2e7d32", "#6a1b9a"][i % 4], text: "#ffffff" })),
  stops:    STOPS,
  services: { Daily: DAILY },
  trips:    given.flatMap(tripsOf),
  shapes:   Object.fromEntries(given.map(({ route, stops }, n) => [`${route}-${n}`, stops.map(({ lon, lat }): [number, number] => [lon, lat])]))
})

/**
 * The usual lines, from 6 AM to 11 PM: TA between North and South by Midway each way, on the hour and every 20
 * minutes; TB the long way round by East, ten minutes off TA; TC from Midway out to West and back, once an hour; TD
 * between North and Far each half hour; and TE between Near and East
 */
export const LINES: Line[] = [
  { route: "TA", stops: [NORTH, MIDWAY, SOUTH], first: 6, last: 23, every: 20 },
  { route: "TA", stops: [SOUTH, MIDWAY, NORTH], first: 6, last: 23, every: 20 },
  { route: "TB", stops: [NORTH, EAST, SOUTH],   first: 6 + 1 / 6, last: 23, every: 20, leg: 7 },
  { route: "TB", stops: [SOUTH, EAST, NORTH],   first: 6 + 1 / 6, last: 23, every: 20, leg: 7 },
  { route: "TC", stops: [MIDWAY, WEST],         first: 6.5, last: 23, every: 60 },
  { route: "TC", stops: [WEST, MIDWAY],         first: 6.75, last: 23, every: 60 },
  { route: "TD", stops: [NORTH, FAR],           first: 6, last: 23, every: 30, leg: 20 },
  { route: "TD", stops: [FAR, NORTH],           first: 6, last: 23, every: 30, leg: 20 },
  { route: "TE", stops: [NEAR, EAST],           first: 6, last: 23, every: 30 },
  { route: "TE", stops: [EAST, NEAR],           first: 6.25, last: 23, every: 30 }
]

export const lines = (given: Line[] = LINES) =>
  feedOf(given)

/**
 * The timetable recorded with the buses of a Wednesday afternoon (tests/map/fixtures/recording.mts), its routes'
 * real stops and shapes, run every day, so today's any day of it
 */
export const recorded = (): FeedData => ({
  ...recordedData,
  start:    DAILY.start,
  end:      DAILY.end,
  services: Object.fromEntries(Object.keys(recordedData.services).map(id => [id, DAILY]))
})

/** A hall of the specs' own at the South stop's door, for a trip or an event to be at */
export const HALL: GazetteerPlace = { name: "Southgate Test Hall", kind: "building", at: [SOUTH.lon, SOUTH.lat] }

/** Answers a page's gazetteer with the build's and some places more, from before it loads */
export const routePlaces = (page: Page, places: GazetteerPlace[] = [HALL]) => {
  const gazetteer = named<{ places: GazetteerPlace[] }>("gazetteer") ?? { made: {}, places: [] }
  return page.route(patternOf("gazetteer"), route => route.fulfill({ json: { ...gazetteer, places: [...gazetteer.places, ...places] } }))
}

/** Answers a page's timetable with another, from before it loads */
export const routeFeed = (page: Page, feed: FeedData) =>
  page.route(patternOf("gtfs"), route => route.fulfill({ json: feed }))

//#region Umo, answered from a timetable

/**
 * A bus on a trip of a timetable: which, as Umo numbers it; how many seconds behind its times it's running; the trip
 * Umo tags it with, its own unless given; and how many seconds ago it last reported, ten unless given
 */
export type Bus = { id: string, trip: string, late?: number, tag?: string | null, ago?: number }

/** Epoch seconds a bus leaves each stop of its trip today, late as it is */
const leaves = (trip: Trip, at: number, late: number) =>
  trip.times.map(time => serviceDayStart(localDay(at)) / 1000 + time + late)

/**
 * A bus as Umo reports it at an instant: where its trip's times, late as it is, have it, along its shape, its fix
 * ten seconds old; before its trip it waits at the first stop, and after it, at the last
 */
export const vehicleOf = (feed: FeedData, { id, trip: tripId, late = 0, tag = tripId, ago = 10 }: Bus, at: number): Vehicle => {
  const indexed = withIndexes(feed)
  const trip    = indexed.trips.find(trip => trip.id === tripId)!
  const times   = leaves(trip, at, late)
  const now     = at / 1000
  const next    = Math.max(1, Math.min(trip.stops.length - 1, times.findIndex(time => time > now) === -1 ? trip.stops.length - 1 : times.findIndex(time => time > now)))
  const share   = Math.max(0, Math.min(1, (now - times[next - 1]) / (times[next] - times[next - 1])))
  const [from, to] = [trip.stops[next - 1], trip.stops[next]].map(stop => feed.stops[stop])
  const line      = lineOf(indexed, trip)
  const positions = positionsOf(indexed, trip)
  const [lon, lat] = line && positions
    ? pointAt(line, positions[next - 1] + (positions[next] - positions[next - 1]) * share).point
    : [from.lon + (to.lon - from.lon) * share, from.lat + (to.lat - from.lat) * share]
  return {
    id,
    lat,
    lon,
    gpsTime:         at - ago * 1000,
    secsSinceReport: ago,
    heading:         null,
    kph:             share > 0 && share < 1 ? 30 : 0,
    route:           { id: trip.route },
    dir:             { dirNameShort: trip.headsign },
    tripTag:         tag,
    vehiclePosition: { currentStopTag: from.id, atCurrentStop: share === 0 }
  }
}

/** Umo's predictions for a bus at an instant: when it leaves each stop of its trip still ahead, late as it is */
export const predictionsOf = (feed: FeedData, { id, trip: tripId, late = 0, tag = tripId }: Bus, at: number): StopPredictions[] => {
  const trip = feed.trips.find(trip => trip.id === tripId)!
  return leaves(trip, at, late).flatMap((time, position) => time * 1000 < at ? [] : [{
    route:  { id: trip.route },
    stop:   { id: feed.stops[trip.stops[position]].id },
    values: [{ timestamp: time * 1000, vehicleId: id, tripId: tag, affectedByLayover: false }]
  }])
}

/**
 * Answers Umo for a page, which nothing else reaches: its vehicles and its predictions made from `buses` of a
 * timetable as of the page's own clock, faked or not; with `status`, every ask is answered with that instead, and its
 * headers; stalled, none is answered at all. What's set on what it gives changes the next answer, and
 * `asks` counts the asks for vehicles
 */
export const routeUmo = async (page: Page, feed?: FeedData, buses: Bus[] = []) => {
  const held: Route[] = []
  const umo = {
    buses,
    /** What else Umo predicts, as of an instant, beside each bus's own stops ahead */
    also:      (_at: number): StopPredictions[] => [],
    status:    undefined as number | undefined,
    headers:   {} as Record<string, string>,
    /** Whether Umo takes every ask and never answers, until `release` lets those held go unanswered */
    isStalled: false,
    release:   async () => {
      umo.isStalled = false
      for (const route of held.splice(0))
        await route.abort().catch(() => {})
    },
    asks:      0
  }
  await page.route(/umoiq\.com/, async route => {
    const isVehicles = /\/vehicles$/.test(new URL(route.request().url()).pathname)
    if (isVehicles)
      umo.asks++
    if (umo.isStalled)
      return void held.push(route)
    if (umo.status)
      return route.fulfill({ status: umo.status, headers: { "access-control-allow-origin": "*", ...umo.headers }, body: "" })
    // The page's own clock, which a spec may have faked; a page between documents has none to ask
    const at = await page.evaluate(() => Date.now()).catch(() => Date.now())
    return route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json:    !feed ? [] : isVehicles ? umo.buses.map(bus => vehicleOf(feed, bus, at)) : [...umo.buses.flatMap(bus => predictionsOf(feed, bus, at)), ...umo.also(at)]
    })
  })
  return umo
}

//#endregion

//#region The clock, and a trip planned

/**
 * Opens a page of the map, Directions unless told, at a time of today, with a timetable of the spec's, Umo answering
 * with some of its buses, none unless given, and places of the spec's among the build's where given. Gives Umo's
 * stand-in, to change what it answers
 */
export const openAt = async (page: Page, fixture: Fixture, at: number, path = "/map/directions", feed: FeedData = lines(), buses: Bus[] = [], places?: GazetteerPlace[]) => {
  await page.clock.install({ time: at })
  if (places)
    await routePlaces(page, places)
  await routeFeed(page, feed)
  const umo = await routeUmo(page, feed, buses)
  await open(page, fixture.origin, path)
  return umo
}

/** How often the app's clock ticks (src/shell/lifecycle.mts), which a page's clock is moved on by */
const TICK_MS = 15_000

/** Moves a page's installed clock on, a tick of the app's at a time, so each tick's work is done before the next */
export const advance = async (page: Page, ms: number) => {
  for (let left = ms; left > 0; left -= TICK_MS)
    await page.clock.fastForward(Math.min(left, TICK_MS))
}

/** Chooses an end of Directions' trip by typing its name and taking the suggestion of that name */
export const chooseEnd = async (page: Page, end: "from" | "to", name: string) => {
  const { [end]: field, option } = directions(page)
  await field.fill(name)
  await option(name).first().click()
  await expect(field).toHaveValue(name)
}

/** Plans a trip in Directions, already open, from one place to another by their names, the start first */
export const planTrip = async (page: Page, from: { name: string }, to: { name: string }) => {
  await chooseEnd(page, "from", from.name)
  await chooseEnd(page, "to", to.name)
}

//#endregion
