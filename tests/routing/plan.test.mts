import { test, expect } from "vitest"
import fc from "fast-check"
import { canAlight, canBoard, isServiceActive, serviceDayStart, withIndexes, type Feed, type FeedData, type Trip } from "../../src/transit/feed.mts"
import { distance } from "../../src/geo/projection.mts"
import { type StopPredictions, forecastOf } from "../../src/transit/observations/umo.mts"
import { BOARDING, type Run, buildRuns as runsOf, lateness, slack, spread, uncertainty } from "../../src/transit/models/forecast.mts"
import {
  ALTERNATIVES, HORIZON, LEEWAY, STICKINESS, WALK_RELUCTANCE,
  buildConnections, cost, dominates, isNoHelp, itineraryKey, plan, planBy, rides, scan, walkOnly,
  type Itinerary, type RideLeg
} from "../../src/routing/plan.mts"
import type { Place } from "../../src/places/search.mts"
import {
  MAX_ACCESS_WALK, MAX_TRANSFER_WALK, createWalks, estimatedMeters, walkAllowance, walkSeconds, type Walks
} from "../../src/routing/walks.mts"
import { emptyModel } from "../../src/transit/models/model.mts"
import { update } from "../../src/transit/models/fit.mts"
import { holdProbability, isLikely } from "../../src/transit/models/estimates.mts"
import { probit } from "../../src/shared/normal.mts"
import type { Visit } from "../../src/transit/inference/events.mts"
import { type Day, addDays } from "../../src/shared/time.mts"
import { recordedData } from "../map/fixtures/recording.mts"

// The planner properties are cheap and the interesting cases are rare, so look harder, but for the ones that scan,
// plan or brute-force a whole feed on every run, which look as hard as a second allows under load
fc.configureGlobal({ numRuns: 1000 })
const HEAVY = 200
const TODAY = "2026-10-01"
const BASE = serviceDayStart(TODAY) / 1000
const CENTER = { lat: 43.135, lon: -70.93 }

// Integers, since fc.double favors edge cases like 0 that would pile every stop in one spot
const offset = (place: { lat: number, lon: number }, size: number) =>
  fc
    .tuple(fc.integer({ min: -size, max: size }), fc.integer({ min: -size, max: size }))
    .map(([lat, lon]): Place => ({ lat: place.lat + lat * 1e-5, lon: place.lon + lon * 1.4e-5, name: "" }))

// Spread over several km, so riding beats walking and transfers matter
const near = offset(CENTER, 8000)

// Small feeds: a few stops within a few km, a few trips that may revisit stops like loops do, wait at some stops
// before leaving, and let nobody on or off at some
const feed = fc
  .array(near, { minLength: 2, maxLength: 8 })
  .chain(stops =>
    fc.record({
      stops: fc.constant(stops),
      trips: fc.array(
        fc.record({
          stops: fc.array(fc.nat(stops.length - 1), { minLength: 2, maxLength: 6 }),
          first: fc.integer({ min: 7 * 3600, max: 11 * 3600 }),
          gaps:  fc.array(fc.nat({ max: 300 }), { minLength: 8, maxLength: 8 }),
          waits: fc.array(fc.nat({ max: 90 }), { minLength: 8, maxLength: 8 }),
          timepoints: fc.uniqueArray(fc.nat(5), { maxLength: 3 }),
          noPickup:   fc.uniqueArray(fc.nat(5), { maxLength: 2 }),
          noDropOff:  fc.uniqueArray(fc.nat(5), { maxLength: 2 })
        }),
        { minLength: 1, maxLength: 8 }
      )
    })
  )
  .map(({ stops, trips }): Feed => {
    const data: FeedData = {
      version: "test",
      start: "2000-01-01",
      end: "2099-12-31",
      routes: [{ id: "R", name: "R", long: "Route", color: "#000000", text: "#FFFFFF" }],
      stops: stops.map((stop, i) => ({ ...stop, id: `${i}`, name: `Stop ${i}` })),
      services: { daily: { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] } },
      trips: trips.map((trip, i) => {
        const last = trip.stops.length - 1
        const positions = (among: number[], isMeaningful: (position: number) => boolean) =>
          among.filter(position => position <= last && isMeaningful(position)).sort((a, b) => a - b)
        // Getting to each stop a gap after leaving the one before, and leaving it after waiting there
        const arrivals: number[] = []
        const times: number[] = []
        trip.stops.forEach((_, j) => {
          arrivals.push(j === 0 ? trip.first : times[j - 1] + trip.gaps[j - 1])
          times.push(arrivals[j] + (j === 0 ? 0 : trip.waits[j - 1]))
        })
        const noPickup = positions(trip.noPickup, position => position < last)
        const noDropOff = positions(trip.noDropOff, position => position > 0)
        return {
          id: `T${i}`,
          route: "R",
          service: "daily",
          headsign: "",
          shape: "",
          stops: trip.stops,
          times,
          ...arrivals.some((arrival, j) => arrival !== times[j]) ? { arrivals } : {},
          ...noPickup.length ? { noPickup } : {},
          ...noDropOff.length ? { noDropOff } : {},
          timepoints: positions(trip.timepoints, () => true)
        }
      }),
      shapes: {}
    }
    return withIndexes(data)
  })

// Starting near where some trip is about to leave, and ending near a stop some trip reaches
const scenario = feed.chain(feed =>
  fc.record({
    feed: fc.constant(feed),
    trip: fc.constantFrom(...feed.trips),
    destination: fc.constantFrom(...feed.trips.flatMap(trip => trip.stops.slice(1))),
    early: fc.nat({ max: 1200 })
  })
  .chain(({ trip, destination, early }) =>
    fc.record({
      feed:  fc.constant(feed),
      from:  offset(feed.stops[trip.stops[0]], 400),
      to:    offset(feed.stops[destination], 400),
      start: fc.constant(BASE + trip.times[0] - early)
    })
  )
)

/** When an itinerary feels like it gets there: when it does, with the walk from its last bus counted as walking feels */
const feltEnd = (itinerary: Itinerary) => {
  const walk = itinerary.legs.at(-1)!
  return itinerary.end + (WALK_RELUCTANCE - 1) * (walk.end - walk.start)
}

// The itinerary with at most two rides (or one) that feels soonest there, by brute force, leaving each boarding the
// slack the planner needs: a walk's allowance, how unsure getting off the last bus is, and the bus's own. When it
// feels there, and when it is
const bruteForce = (feed: Feed, runs: Run[], from: Place, to: Place, start: number, maxRides = 2) => {
  let best = { felt: Infinity, end: Infinity }
  const stops = feed.stops

  const finish = (stop: number, time: number) => {
    const walk = walkSeconds(estimatedMeters(stops[stop], to))
    if (estimatedMeters(stops[stop], to) <= MAX_ACCESS_WALK && time + walk * WALK_RELUCTANCE < best.felt)
      best = { felt: time + walk * WALK_RELUCTANCE, end: time + walk }
  }

  const rides = function * (ready: (stop: number) => number) {
    for (const run of runs)
      for (let i = 0; i < run.trip.stops.length; i++)
        for (let j = i + 1; j < run.trip.stops.length; j++)
          if (
            canBoard(run.trip, i) && canAlight(run.trip, j) &&
            run.departures[i] >= ready(run.trip.stops[i]) + slack(run, i, run.departures[i], start) &&
            run.departures[i] >= start &&
            run.departures[j - 1] <= start + HORIZON
          )
            yield { run, alight: run.trip.stops[j], arrival: run.arrivals[j] }
  }

  const access = (stop: number) =>
    estimatedMeters(from, stops[stop]) <= MAX_ACCESS_WALK
      ? start + walkAllowance(estimatedMeters(from, stops[stop]), "estimate")
      : Infinity

  for (const first of rides(access)) {
    finish(first.alight, first.arrival)
    if (maxRides < 2)
      continue

    const ready = first.arrival + uncertainty(first.arrival - start)
    const transfer = (stop: number) => {
      const meters = estimatedMeters(stops[first.alight], stops[stop])
      return (
        stop === first.alight       ? ready :
        meters <= MAX_TRANSFER_WALK ? ready + walkAllowance(meters, "estimate") :
                                      Infinity
      )
    }
    for (const second of rides(transfer))
      if (second.run !== first.run)
        finish(second.alight, second.arrival)
  }
  return best
}

const expectValid = (feed: Feed, itinerary: Itinerary, from: Place, to: Place, start: number) => {
  expect(itinerary.start).toBeGreaterThanOrEqual(start)
  expect(itinerary.end).toBe(itinerary.legs.at(-1)!.end)

  let at: Place = from
  let time = itinerary.start
  // The earliest the next bus can be counted on to be caught, with the slack it needs on top
  let ready = itinerary.start
  let previousRun: Run | undefined
  for (const leg of itinerary.legs) {
    expect(leg.start).toBeGreaterThanOrEqual(time)
    if (leg.kind === "walk") {
      expect(distance(at, leg.from)).toBe(0)
      expect(leg.meters).toBeCloseTo(estimatedMeters(leg.from, leg.to), 3)
      expect(leg.end - leg.start).toBe(walkSeconds(leg.meters))
      ready += walkAllowance(leg.meters, "estimate")
      at = leg.to
    }
    else {
      const { run, fromPosition, toPosition } = leg
      expect(fromPosition).toBeLessThan(toPosition)
      // Never on where the stop time says nobody gets on, nor off where nobody gets off
      expect(canBoard(run.trip, fromPosition)).toBe(true)
      expect(canAlight(run.trip, toPosition)).toBe(true)
      expect(distance(at, feed.stops[run.trip.stops[fromPosition]])).toBe(0)
      expect(leg.start).toBe(run.departures[fromPosition])
      expect(leg.end).toBe(run.arrivals[toPosition])
      if (run !== previousRun)
        expect(leg.start).toBeGreaterThanOrEqual(ready + slack(run, fromPosition, leg.start, start) - 1e-6)
      previousRun = run
      ready = leg.end + uncertainty(leg.end - start)
      at = feed.stops[run.trip.stops[toPosition]]
    }
    time = leg.end
  }
  expect(distance(at, to)).toBe(0)
}

// Walking in straight lines, as the planner does without a network, the same object for each feed
const walksCache = new WeakMap<Feed, Walks>()
const walksOf = (feed: Feed) => {
  if (!walksCache.has(feed))
    walksCache.set(feed, createWalks(feed.stops))
  return walksCache.get(feed)!
}

test("scan finds a valid itinerary, with the slack every boarding needs, whenever a bus gets there, feeling there no later than any with two rides", () =>
  fc.assert(fc.property(scenario, ({ feed, from, to, start }) => {
    const runs = buildRuns(feed, TODAY, [])
    const itinerary = scan(feed, walksOf(feed), runs, buildConnections(runs, start), from, to, start, { now: start })
    const best = bruteForce(feed, runs, from, to, start)

    if (itinerary)
      expectValid(feed, itinerary, from, to, start)
    if (best.felt < Infinity) {
      expect(itinerary).toBeDefined()
      expect(feltEnd(itinerary!)).toBeLessThanOrEqual(best.felt + 1e-6)
    }
  }), { numRuns: HEAVY })
)

/** What plan and planBy both promise of their options: valid, each way once, none beating another on every count, best first */
const expectOptions = (feed: Feed, options: Itinerary[], from: Place, to: Place, now: number, by?: number) => {
  expect(options.length).toBeLessThanOrEqual(ALTERNATIVES)
  for (const option of options)
    expectValid(feed, option, from, to, now)
  expect(new Set(options.map(itineraryKey)).size).toBe(options.length)
  for (const a of options)
    for (const b of options)
      expect(dominates(a, b)).toBe(false)
  options.slice(1).forEach((option, i) => expect(cost(option, now, by)).toBeGreaterThanOrEqual(cost(options[i], now, by)))
}

/** Meters walked over an itinerary */
const walkedOver = (itinerary: Itinerary) =>
  itinerary.legs.reduce((meters, leg) => meters + (leg.kind === "walk" ? leg.meters : 0), 0)

/** Whether a bus itinerary walks less than the whole way, which is the least plan and planBy ask of one */
const savesWalking = (feed: Feed, itinerary: Itinerary, from: Place, to: Place) =>
  walkedOver(itinerary) < walksOf(feed).between(from, to).meters

test("plan suggests valid ways, each once, none beating another on every count, best first, and however long walking is, the way that feels soonest is among them or beaten, give or take the leeway, where it's any help against walking", () =>
  fc.assert(fc.property(scenario, ({ feed, from, to, start }) => {
    const runs = buildRuns(feed, TODAY, [])
    const options = plan(feed, walksOf(feed), runs, from, to, start)
    expectOptions(feed, options, from, to, start)
    for (const option of options)
      expect(savesWalking(feed, option, from, to)).toBe(true)
    const quickest = scan(feed, walksOf(feed), runs, buildConnections(runs, start), from, to, start, { now: start })
    if (quickest && savesWalking(feed, quickest, from, to) && !isNoHelp(quickest, walksOf(feed).between(from, to).meters))
      expect(options.some(option => itineraryKey(option) === itineraryKey(quickest) || dominates(option, quickest, LEEWAY) || cost(option, start) <= cost(quickest, start))).toBe(true)
  }), { numRuns: HEAVY })
)

test("dominating is a strict order on what a rider weighs: nothing beats itself, and a way beaten by one that's beaten is beaten", () =>
  fc.assert(fc.property(scenario, ({ feed, from, to, start }) => {
    const runs = buildRuns(feed, TODAY, [])
    const connections = buildConnections(runs, start)
    const ways = [0, 300, 600].flatMap(later => [true, false].map(direct => scan(feed, walksOf(feed), runs, connections, from, to, start + later, { now: start, direct }))).filter(way => way !== undefined)
    for (const a of ways) {
      expect(dominates(a, a)).toBe(false)
      for (const b of ways)
        for (const c of ways)
          if (dominates(a, b) && dominates(b, c))
            expect(dominates(a, c)).toBe(true)
    }
  }))
)

/** The same feed with its stops in another order, keeping their ids, as a newer timetable may number them */
const renumbered = (feed: Feed, seed: number) => {
  const order = feed.stops.map((_, i) => i).sort((a, b) => (a * 7919 + seed) % 1009 - (b * 7919 + seed) % 1009 || a - b)
  const index = new Map(order.map((was, now) => [was, now]))
  return withIndexes({
    ...feed,
    stops: order.map(i => feed.stops[i]),
    trips: feed.trips.map(trip => ({ ...trip, stops: trip.stops.map(stop => index.get(stop)!) }))
  })
}

/** The stops an itinerary gets on and off at, by id */
const stopsOf = (feed: Feed, itinerary: Itinerary) =>
  itinerary.legs.flatMap(leg => leg.kind === "ride" ? [leg.fromPosition, leg.toPosition].map(position => feed.stops[leg.run.trip.stops[position]].id) : [])

test("a timetable with its stops numbered otherwise plans the same itineraries, by the same stops", () =>
  fc.assert(fc.property(scenario, fc.nat(), ({ feed, from, to, start }, seed) => {
    const other = renumbered(feed, seed)
    const before = plan(feed, walksOf(feed), buildRuns(feed, TODAY, []), from, to, start)
    const after = plan(other, walksOf(other), buildRuns(other, TODAY, []), from, to, start)
    expect(after.map(itineraryKey)).toEqual(before.map(itineraryKey))
    expect(after.map(itinerary => stopsOf(other, itinerary))).toEqual(before.map(itinerary => stopsOf(feed, itinerary)))
  }), { numRuns: HEAVY })
)

test("a run's connections keep a chronology however unevenly its stops are delayed, as the timetable's handoff or a source can leave them", () =>
  fc.assert(fc.property(feed, fc.array(fc.integer({ min: -1800, max: 3600 }), { minLength: 1, maxLength: 12 }), (feed, shifts) => {
    const shifted = (times: number[]) => times.map((time, i) => time + shifts[i % shifts.length])
    const runs = buildRuns(feed, TODAY, []).map(run => ({ ...run, arrivals: shifted(run.arrivals), departures: shifted(run.departures) }))
    const connections = buildConnections(runs, BASE + 6 * 3600)
    fc.pre(connections.length > 0)
    for (const connection of connections)
      expect(connection.arrival).toBeGreaterThanOrEqual(connection.departure)
    for (const own of Map.groupBy(connections, connection => connection.run).values())
      own.sort((a, b) => a.position - b.position).forEach((connection, i) => {
        if (i && connection.position === own[i - 1].position + 1)
          expect(connection.departure).toBeGreaterThanOrEqual(own[i - 1].arrival)
      })
  }))
)

/** The day's runs, as Umo's predictions forecast them, answered at an epoch second, by default before anything here */
const buildRuns = (feed: Feed, today: Day, predictions: StopPredictions[], model?: Parameters<typeof runsOf>[3], at = -Infinity) =>
  runsOf(feed, today, forecastOf(predictions, at), model)

/** Umo predicting a trip's bus at one of its stops */
const predict = (stop: { id: string }, tripId: string, at: number, isLive = true): StopPredictions => ({
  route: { id: "R" },
  stop:  { id: stop.id },
  values: [{ timestamp: at * 1000, vehicleId: "V", tripId, affectedByLayover: !isLive }]
})

/** A feed of trips along the same stops, at their own times and timepoints, and whatever else each says */
const lineFeed = (trips: ({ times: number[], timepoints: number[] } & Partial<Trip>)[]) =>
  withIndexes({
    version: "test",
    start: "2000-01-01",
    end: "2099-12-31",
    routes: [{ id: "R", name: "R", long: "Route", color: "#000000", text: "#FFFFFF" }],
    stops: trips[0].times.map((_, i) => ({ ...CENTER, lat: CENTER.lat + i * 0.01, id: `${i}`, name: `Stop ${i}` })),
    services: { daily: { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] } },
    trips: trips.map(({ times, ...rest }, i) => ({
      id: `T${i}`, route: "R", service: "daily", headsign: "", shape: "", stops: times.map((_, j) => j), times, ...rest
    })),
    shapes: {}
  })

// A timetable the property below failed on before it left out ways that are no help: the nearer stop saves some
// walking, but its loop takes over half again as long as walking while walking over half as far
const NEARER_STOP = {
  feed: withIndexes({
    ...lineFeed([
      { stops: [0, 1, 0, 1], times: [39353, 39424, 39613, 39741], arrivals: [39353, 39372, 39535, 39731], noPickup: [0], timepoints: [2] },
      { stops: [0, 1, 0, 1], times: [36564, 36917, 37003, 37063], arrivals: [36564, 36863, 36957, 37061], noPickup: [0], noDropOff: [2], timepoints: [1, 3] }
    ]),
    stops: [
      { lat: 43.15044, lon: -70.99937, name: "Stop 0", id: "0" },
      { lat: 43.14293, lon: -71.006356, name: "Stop 1", id: "1" }
    ]
  }),
  from: { lat: 43.14912, lon: -71.003612, name: "" },
  to: { lat: 43.14384, lon: -71.006356, name: "" },
  start: BASE + 35745
}

test("plan's best option feels no worse than catching a bus from a nearer stop, where that helps against walking the whole way, unless an option beats it on every count", () =>
  fc.assert(fc.property(scenario, ({ feed, from, to, start }) => {
    const walks = walksOf(feed)
    const { meters: wholeWalk } = walks.between(from, to)
    const runs = buildRuns(feed, TODAY, [])
    const connections = buildConnections(runs, start)
    const options = plan(feed, walks, runs, from, to, start)
    const quickest = scan(feed, walks, runs, connections, from, to, start, { now: start, direct: true })
    fc.pre(options.length > 0 && quickest !== undefined)

    const meters = quickest!.legs[0].kind === "walk" ? quickest!.legs[0].meters : 0
    feed.stops.forEach((stop, access) => {
      if (estimatedMeters(from, stop) >= meters)
        return
      const nearer = scan(feed, walks, runs, connections, from, to, start, { now: start, direct: true, access })
      if (nearer && savesWalking(feed, nearer, from, to) && !isNoHelp(nearer, wholeWalk) && !options.some(option => dominates(option, nearer, LEEWAY)))
        expect(cost(options[0], start)).toBeLessThanOrEqual(cost(nearer, start) + 1e-6)
    })
  }), { numRuns: HEAVY, examples: [[NEARER_STOP]] })
)

test("nobody boards an arrivals-only stop, even when it's the only one in reach", () => {
  const times = [8 * 3600, 8 * 3600 + 600, 8 * 3600 + 1200]
  const from = { ...CENTER, lat: CENTER.lat + 0.0001, name: "" }
  const to = { ...CENTER, lat: CENTER.lat + 0.02, name: "" }
  const open = lineFeed([{ times, timepoints: [] }])
  const closed = lineFeed([{ times, timepoints: [], noPickup: [0] }])
  const at = (feed: Feed) => plan(feed, createWalks(feed.stops), buildRuns(feed, TODAY, []), from, to, BASE + times[0] - 300)
  expect(at(open).map(itinerary => stopsOf(open, itinerary))).toEqual([["0", "2"]])
  expect(at(closed)).toEqual([])
})

test("a bus that waits at a stop gets there before it leaves, and a ride ends on getting there", () => {
  const times = [8 * 3600, 8 * 3600 + 700, 8 * 3600 + 1200]
  const arrivals = [8 * 3600, 8 * 3600 + 600, 8 * 3600 + 1200]
  const feed = lineFeed([{ times, arrivals, timepoints: [] }])
  const run = runOn(buildRuns(feed, TODAY, []), "T0")
  expect(run.arrivals[1]).toBe(BASE + arrivals[1])
  expect(run.departures[1]).toBe(BASE + times[1])
  const from = { ...CENTER, lat: CENTER.lat + 0.0001, name: "" }
  const to = { ...CENTER, lat: CENTER.lat + 0.0101, name: "" }
  const [itinerary] = plan(feed, createWalks(feed.stops), buildRuns(feed, TODAY, []), from, to, BASE + times[0] - 300)
  expect(itinerary.legs[1]).toMatchObject({ kind: "ride", start: BASE + times[0], end: BASE + arrivals[1] })
})

const runOn = (runs: Run[], trip: string) =>
  runs.find(run => run.trip.id === trip && run.base === BASE)!

test("live delays shift a trip's times", () =>
  fc.assert(fc.property(feed, fc.integer({ min: -300, max: 900 }), (feed, delay) => {
    const trip = feed.trips[0]
    // A stop visited twice gets the prediction matched to the nearer visit
    fc.pre(trip.stops.indexOf(trip.stops.at(-1)!) === trip.stops.length - 1)
    const stop = feed.stops[trip.stops.at(-1)!]
    const scheduled = serviceDayStart(TODAY) / 1000 + trip.times.at(-1)!
    // An early bus would hold at a timepoint on the way, and be on time from there on
    fc.pre(delay >= 0 || trip.timepoints.length === 0)
    const runs = buildRuns(feed, TODAY, [predict(stop, trip.id, scheduled + delay)])
    const run = runs.find(run => run.trip === trip && run.base === serviceDayStart(TODAY) / 1000)!
    expect(run.isLive).toBe(true)
    expect(run.departures[trip.stops.length - 1]).toBe(scheduled + delay)
  }))
)

test("trips Umo skips over at a stop it's predicting aren't coming, and only those, as a far look ahead at one stop says nothing of another", () =>
  fc.assert(fc.property(feed, fc.nat(), (feed, pick) => {
    const trip = feed.trips[pick % feed.trips.length]
    const stop = feed.stops[trip.stops[0]]
    const predicted = BASE + trip.times[0]
    const runs = buildRuns(feed, TODAY, [predict(stop, trip.id, predicted, false)])

    for (const other of feed.trips)
      for (const base of [BASE - 86400, BASE, BASE + 86400]) {
        const isKept = runs.some(run => run.trip === other && run.base === base)
        const isPredicted = other === trip && base === BASE
        // Answered before anything here, so each run may be off by the most a time can be
        const isMissed = other.stops.some((at, position) => feed.stops[at].id === stop.id && base + other.times[position] <= predicted - uncertainty(Infinity))
        expect(isKept).toBe(isPredicted || !isMissed)
      }
  }))
)

test("a bus due at a stop before Umo answered for it isn't taken as not coming for being missing there, as it's been and gone", () => {
  const feed = lineFeed([0, 1].map(hour => ({ times: [8 + hour, 8.1 + hour, 8.2 + hour].map(time => time * 3600), timepoints: [] })))
  // Umo answers at 8:05, after T0 left stop 0, with T1 there at 9:00
  const runs = buildRuns(feed, TODAY, [predict(feed.stops[0], "T1", BASE + 9 * 3600)], undefined, BASE + 8 * 3600 + 300)
  expect(runOn(runs, "T0")).toBeDefined()
  // Answered before T0 was due, its missing there is news
  expect(runOn(buildRuns(feed, TODAY, [predict(feed.stops[0], "T1", BASE + 9 * 3600)], undefined, BASE + 7 * 3600), "T0")).toBeUndefined()
})

test("Umo looking ahead at a stop says a run isn't coming only through a trip it names, and only for a run due there sooner than it may be running late", () => {
  const feed = lineFeed([8, 8 + 58 / 60, 9].map(hour => ({ times: [hour * 3600, hour * 3600 + 600], timepoints: [] })))
  const answered = BASE + 7 * 3600
  const tripless = predict(feed.stops[0], "T2", BASE + 9 * 3600)
  tripless.values[0].tripId = null
  // A prediction without a trip says nothing of which runs aren't coming
  expect(runOn(buildRuns(feed, TODAY, [tripless], undefined, answered), "T0")).toBeDefined()
  // T2 at 9:00 is news that T0, due an hour before, isn't coming, but T1, due two minutes before, may just be late
  const runs = buildRuns(feed, TODAY, [predict(feed.stops[0], "T2", BASE + 9 * 3600)], undefined, answered)
  expect(runOn(runs, "T0")).toBeUndefined()
  expect(runOn(runs, "T1")).toBeDefined()
})

test("an early bus waits at a timepoint for its scheduled time, and a late one goes straight on", () =>
  fc.assert(fc.property(fc.integer({ min: 1, max: 4 }), fc.integer({ min: -600, max: 600 }), (timepoint, delay) => {
    const times = [8, 9, 10, 11, 12, 13].map(hour => hour * 3600)
    const feed = lineFeed([{ times, timepoints: [timepoint] }])
    const run = runOn(buildRuns(feed, TODAY, [predict(feed.stops[0], "T0", BASE + times[0] + delay)]), "T0")
    times.forEach((_, position) => {
      const isHeld = delay < 0 && position >= timepoint
      expect(lateness(run, position)).toBe(isHeld ? 0 : delay)
      expect(run.departures[position] - run.arrivals[position]).toBe(isHeld && position === timepoint ? -delay : 0)
    })
  }))
)

test("with an empty model, how far off a bus may be is the uncertainty for its lead alone, less the chance it waits for its time", () =>
  fc.assert(fc.property(feed, fc.integer({ min: -600, max: 4 * 3600 }), fc.boolean(), (feed, lead, isLive) => {
    const runs = buildRuns(feed, TODAY, [])
    for (const run of runs.slice(0, 5)) {
      run.isLive = isLive
      run.trip.stops.forEach((_, position) => {
        const time = run.departures[position]
        const now = time - lead
        expect(spread(run, position, time, now)).toBe(uncertainty(lead))
        // The timetable's own word on waiting is the prior, and the slack covers the rest of the ways it might leave
        const waits = holdProbability(emptyModel(), "R", "", run.trip.timepoints.includes(position))
        const share = probit((0.85 - waits) / (1 - waits)) / probit(0.85)
        expect(slack(run, position, time, now)).toBeCloseTo(Math.max(BOARDING, uncertainty(lead) * (isLive ? 1 : 2) * share), 6)
      })
    }
  }))
)

test("a bus as likely as not to wait for its time gets the slack of one that doesn't, and a sure one a boarding's", () => {
  const times = [8 * 3600, 9 * 3600, 10 * 3600]
  const feed = lineFeed([{ times, timepoints: [1] }])
  const [run] = buildRuns(feed, TODAY, [])
  const now = BASE + times[1] - 600
  const at = (holdChance: number[], late = 0) => slack({ ...run, holdChance, departures: run.departures.map(time => time + late) }, 1, BASE + times[1] + late, now)
  expect(at([0, 0.5, 0])).toBeGreaterThan(at([0, 0, 0]) * 0.5)
  expect(at([0, 0.9, 0])).toBe(BOARDING)
  // Running late, it isn't waiting for anything
  expect(at([0, 0.9, 0], 60)).toBe(at([0, 0, 0], 60))
})

test("a stop where buses turn out to wait for their time is held at", () => {
  const times = [8, 9, 10].map(hour => hour * 3600)
  const feed = lineFeed([{ times, timepoints: [] }])
  const waited = Array.from({ length: 20 }, (_, i): Visit => ({
    vehicle: `V${i}`, route: "R", stop: "1", arrive: BASE - 600, depart: BASE, trip: "T0", position: 1, isEnd: false, scheduled: BASE
  }))
  const [run] = buildRuns(feed, TODAY, [], update(emptyModel(), addDays(TODAY, -1), waited))
  expect(run.holdChance.map(isLikely)).toEqual([false, true, false])
})

/** The buses an itinerary rides, by trip */
const busesOf = (itinerary: Itinerary) =>
  itinerary.legs.flatMap(leg => leg.kind === "ride" ? [leg.run.trip.id] : []).join(" ")

/** Over scans a minute apart to be there by `by`, as far ahead as planBy looks: the latest leaving of any that gets there in time and is any help against walking, and on one bus */
const scansBy = (feed: Feed, runs: Run[], from: Place, to: Place, by: number, now: number) => {
  const connections = buildConnections(runs, now, Math.max(now + HORIZON, by))
  let [latest, latestDirect]: (Itinerary | undefined)[] = [undefined, undefined]
  for (let start = now; start <= by; start += 60)
    for (const direct of [false, true]) {
      const found = scan(feed, walksOf(feed), runs, connections, from, to, start, { now, direct, by })
      if (!found || found.end > by || !savesWalking(feed, found, from, to) || isNoHelp(found, walksOf(feed).between(from, to).meters))
        continue
      if (found.start > (latest?.start ?? -Infinity))
        latest = found
      if (direct && found.start > (latestDirect?.start ?? -Infinity))
        latestDirect = found
    }
  return { latest, latestDirect }
}

// Planned from up to ten hours before the trip's buses, as a goal saved for tomorrow morning is tonight, which puts
// them past HORIZON, and mostly from just before, as the brute force scans a minute at a time up to the time asked
const earlier = fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, fc.integer({ min: 0, max: 10 * 3600 }))

test("planBy's options all arrive by the time asked with every boarding's slack, however far ahead that is, are what plan promises, and short of a full list have the latest-leaving bus that makes it, by the way of catching it that feels best", () =>
  fc.assert(fc.property(scenario, earlier, fc.integer({ min: 600, max: 5400 }), ({ feed, from, to, start }, earlier, ahead) => {
    const runs = buildRuns(feed, TODAY, [])
    const now = start - earlier
    const by = start + ahead
    const options = planBy(feed, walksOf(feed), runs, from, to, by, now)
    expectOptions(feed, options, from, to, now, by)
    for (const option of options)
      expect(option.end).toBeLessThanOrEqual(by)
    const { latest, latestDirect } = scansBy(feed, runs, from, to, by, now)
    if (latest !== undefined)
      expect(options.length).toBeGreaterThan(0)
    // Give or take the leeway, within which a way ranked better beats it
    if (latestDirect !== undefined && options.length < ALTERNATIVES)
      expect(options.some(option => option.start + LEEWAY >= latestDirect.start || busesOf(option) === busesOf(latestDirect))).toBe(true)
  }), { numRuns: HEAVY })
)

// The recording's timetable: route 3 from Kingsbury Hall out to Durham Road at Mast Road, 5 km off, and route Gables
// from the Gables apartments round campus by Kingsbury Hall
const recorded = recordedData

/** The first day a trip's service runs */
const serviceDayOf = (feed: Feed, trip: Trip) => {
  let day = feed.start
  while (!isServiceActive(feed.services[trip.service], day))
    day = addDays(day, 1)
  return day
}

test("a time to be there by hours after the last bus still gets the last bus first, however much earlier it's there", () => {
  const feed = withIndexes(recorded)
  const stopOf = (name: string) => feed.stops.findIndex(stop => stop.name === name)
  const [kingsbury, mast] = [stopOf("Kingsbury Hall"), stopOf("Durham Road @ Mast Road")]
  const from = { ...feed.stops[kingsbury], name: "Kingsbury Hall" }
  const to = { ...feed.stops[mast], name: "Mast Road" }
  const through = feed.trips.filter(trip => trip.stops.lastIndexOf(mast) > 0)
  const day = serviceDayOf(feed, through[0])
  const base = serviceDayStart(day) / 1000
  /** When the day's last bus gets to Mast Road itself; a later one gets within a walk of it an hour and a half on */
  const last = Math.max(...through.map(trip => base + trip.times[trip.stops.lastIndexOf(mast)]))
  const runs = buildRuns(feed, day, [])
  // From hours before, to be there by two hours after the last bus, which is past every way there, or up to six: the
  // same bus leaving at the same time, however much earlier it gets there
  fc.assert(fc.property(fc.integer({ min: 2 * 3600, max: 10 * 3600 }), fc.oneof(fc.integer({ min: 2 * 3600, max: 6 * 3600 }), fc.constantFrom(160 * 60, 190 * 60)), (before, after) => {
    const now = last - before
    const [best, ...rest] = planBy(feed, walksOf(feed), runs, from, to, last + after, now)
    expect(best).toBeDefined()
    expect(rides(best)).toBe(1)
    expect(best.end).toBeLessThanOrEqual(last + 2 * 3600)
    expect(itineraryKey(best)).toBe(itineraryKey(planBy(feed, walksOf(feed), runs, from, to, last + 2 * 3600, now)[0]))
    for (const option of rest)
      expect(option.start).toBeLessThan(best.start)
  }), { numRuns: 15 })
})

/** The stop an itinerary's last bus gets off at, by name */
const alightsAt = (feed: Feed, itinerary: Itinerary) =>
  feed.stops[(itinerary.legs.findLast(leg => leg.kind === "ride") as RideLeg).run.trip.stops[(itinerary.legs.findLast(leg => leg.kind === "ride") as RideLeg).toPosition]].name

// Gables C, a couple of minutes' walk from the Gables apartments stop, to Kingsbury Hall, a minute's walk from its
// stop, which is the Gables bus's ninth, after Thompson Hall and Mitchell Way, both nearer the start of the ride
// and several minutes' walk from the hall. Walking the whole way takes under twenty minutes, so the earliest
// arrival at every stop near the hall is on foot, and the quickest way there gets off early where it rides at all
test("from Gables C to Kingsbury Hall the Gables bus is offered, leaving now and to be there by a time, however long the wait, and ridden to the hall's own stop rather than got off early to walk", () => {
  const feed = withIndexes(recorded)
  const from = { lat: 43.1443, lon: -70.93756, name: "Gables C" }
  const to = { lat: 43.13407, lon: -70.93489, name: "Kingsbury Hall" }
  const kingsbury = feed.stops.findIndex(stop => stop.name === "Kingsbury Hall")
  const gables = feed.trips.filter(trip => trip.route === "Gables" && trip.stops.includes(kingsbury))
  const day = serviceDayOf(feed, gables[0])
  const base = serviceDayStart(day) / 1000
  const runs = buildRuns(feed, day, [])
  const walk = walkOnly(walksOf(feed), from, to, base)
  expect(walk.end - walk.start).toBeLessThan(20 * 60)
  const isGables = (option: Itinerary) => option.legs.some(leg => leg.kind === "ride" && leg.run.trip.route === "Gables")
  // From up to half an hour before each of the day's Gables buses but the last leaves, so that bus or the next is the
  // one to catch, and the wait may be longer than the walk
  fc.assert(fc.property(fc.constantFrom(...gables.slice(0, -1)), fc.integer({ min: 0, max: 1800 }), (trip, before) => {
    const now = base + trip.times[0] - before
    const options = plan(feed, walksOf(feed), runs, from, to, now)
    expect(options.some(isGables)).toBe(true)
    for (const option of options.filter(isGables))
      expect(alightsAt(feed, option)).toBe("Kingsbury Hall")
    // To be there by a time an hour on, the latest leaving may have to get off early to make it, and only then does
    const by = now + 3600
    const inTime = planBy(feed, walksOf(feed), runs, from, to, by, now)
    expect(inTime.some(option => isGables(option) && alightsAt(feed, option) === "Kingsbury Hall")).toBe(true)
    for (const option of inTime.filter(isGables)) {
      const ride = option.legs.find(leg => leg.kind === "ride") as RideLeg
      const onward = ride.run.arrivals[ride.run.trip.stops.indexOf(kingsbury)] + walkSeconds(estimatedMeters(feed.stops[kingsbury], to))
      expect(alightsAt(feed, option) === "Kingsbury Hall" || onward > by).toBe(true)
    }
  }), { numRuns: 100 })
})

test("scan gets off where it feels soonest: at the stop nearer the end unless getting off early saves more than the walk it adds feels, or alone makes a time to be there by", () =>
  fc.assert(fc.property(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 30, max: 1500 }), (tenths, onward) => {
    // Three stops a kilometer or so apart, the end between the last two, and the bus between them for `onward` seconds
    const times = [8 * 3600, 8 * 3600 + 600, 8 * 3600 + 600 + onward]
    const feed = lineFeed([{ times, timepoints: [] }])
    const from = { ...CENTER, lat: CENTER.lat + 0.0001, name: "" }
    const to = { ...CENTER, lat: CENTER.lat + 0.01 + tenths * 0.001, name: "" }
    const runs = buildRuns(feed, TODAY, [])
    const now = BASE + times[0] - 300
    const connections = buildConnections(runs, now)
    const [early, onward1] = [1, 2].map(stop => walkSeconds(estimatedMeters(feed.stops[stop], to)))
    fc.pre(onward + onward1 * WALK_RELUCTANCE !== early * WALK_RELUCTANCE)
    const isRiddenOn = onward + onward1 * WALK_RELUCTANCE < early * WALK_RELUCTANCE
    const at = (by?: number) => scan(feed, walksOf(feed), runs, connections, from, to, now, { now, by })!
    expect(alightsAt(feed, at())).toBe(isRiddenOn ? "Stop 2" : "Stop 1")
    // Where only getting off early makes it in time, that's the way, and with nothing in time, the earliest way, late
    const [offEarly, riddenOn] = [BASE + times[1] + early, BASE + times[2] + onward1]
    const earliest = Math.min(offEarly, riddenOn)
    expect(alightsAt(feed, at(earliest))).toBe(offEarly < riddenOn ? "Stop 1" : "Stop 2")
    expect(at(earliest).end).toBe(earliest)
    expect(at(earliest - 1).end).toBe(earliest)
  }))
)

/** The runs with one trip's forecast shifted by some seconds */
const shifted = (runs: Run[], trip: string, by: number) =>
  runs.map(run => run.trip.id === trip ? { ...run, arrivals: run.arrivals.map(time => time + by), departures: run.departures.map(time => time + by) } : run)

test("options shown stay shown as a forecast shifts, and make room only for a bus that feels clearly better", () => {
  // Eight buses five minutes apart along three stops: the first five are the options, the sixth just behind them
  const feed = lineFeed([0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ times: [0, 600, 1200].map(time => 8 * 3600 + i * 300 + time), timepoints: [] })))
  const from = { ...CENTER, lat: CENTER.lat + 0.0001, name: "" }
  const to = { ...CENTER, lat: CENTER.lat + 0.0201, name: "" }
  const now = BASE + 8 * 3600 - 600
  const runs = buildRuns(feed, TODAY, [])
  const shown = plan(feed, walksOf(feed), runs, from, to, now)
  expect(shown.map(busesOf)).toEqual(["T0", "T1", "T2", "T3", "T4"])
  // Forecast to leave a couple of minutes before the fifth, the sixth bus would be planned in its place, but the fifth
  // is shown and the sixth isn't clearly better
  const sooner = shifted(runs, "T5", -400)
  expect(plan(feed, walksOf(feed), sooner, from, to, now).map(busesOf)).toEqual(["T0", "T1", "T2", "T3", "T5"])
  expect(plan(feed, walksOf(feed), sooner, from, to, now, shown).map(busesOf)).toEqual(shown.map(busesOf))
  // Leaving just after the first, it's clearly better than the fifth, and joins the options shown, which stay
  const first = plan(feed, walksOf(feed), shifted(runs, "T5", -1300), from, to, now, shown).map(busesOf)
  expect(first).toContain("T5")
  expect(first).toEqual(expect.arrayContaining(shown.map(busesOf)))
})

test("from Gables C to Kingsbury Hall, the options shown stay shown through a tick and the forecasts shifting by seconds, but for a bus about to leave", () => {
  const feed = withIndexes(recorded)
  const from = { lat: 43.1443, lon: -70.93756, name: "Gables C" }
  const to = { lat: 43.13407, lon: -70.93489, name: "Kingsbury Hall" }
  const gables = feed.trips.filter(trip => trip.route === "Gables")
  const base = serviceDayStart(serviceDayOf(feed, gables[0])) / 1000
  const runs = buildRuns(feed, serviceDayOf(feed, gables[0]), [])
  fc.assert(fc.property(fc.integer({ min: 7 * 3600 + 1800, max: 18 * 3600 }), fc.integer({ min: 1, max: 60 }), fc.array(fc.integer({ min: -10, max: 10 }), { minLength: 1, maxLength: 20 }), (second, tick, shifts) => {
    const now = base + second
    const before = plan(feed, walksOf(feed), runs, from, to, now)
    const jittered = runs.map((run, i) => ({ ...run, arrivals: run.arrivals.map(time => time + shifts[i % shifts.length]), departures: run.departures.map(time => time + shifts[i % shifts.length]) }))
    const after = plan(feed, walksOf(feed), jittered, from, to, now + tick, before)
    for (const option of before)
      if (option.start >= now + tick + 60)
        expect(after.map(busesOf)).toContain(busesOf(option))
    expect(after.length).toBeLessThanOrEqual(ALTERNATIVES + 1)
  }), { numRuns: 100 })
})

test("planBy finds nothing when no bus arrives in time, and by the first of plan's options' end, short of a full list, leaves no earlier than that option does", () =>
  fc.assert(fc.property(scenario, ({ feed, from, to, start }) => {
    const runs = buildRuns(feed, TODAY, [])
    expect(planBy(feed, walksOf(feed), runs, from, to, start, start)).toEqual([])
    // The earliest any bus gets there, which a scan to be there by now, as nothing is, falls back to, over every run
    // there is, through tomorrow's: further than planBy looks for a bus to be there by then, which is as far as the
    // time asked
    const connections = buildConnections(runs, start, start + 2 * 86400)
    const earliest = Math.min(...[false, true].map(direct => scan(feed, walksOf(feed), runs, connections, from, to, start, { now: start, direct, by: start })?.end ?? Infinity))
    if (earliest < Infinity)
      expect(planBy(feed, walksOf(feed), runs, from, to, earliest - 1, start)).toEqual([])
    const [best] = plan(feed, walksOf(feed), runs, from, to, start)
    if (!best)
      return
    const inTime = planBy(feed, walksOf(feed), runs, from, to, best.end, start)
    expect(inTime.length).toBeGreaterThan(0)
    if (inTime.length < ALTERNATIVES)
      expect(Math.max(...inTime.map(option => option.start))).toBeGreaterThanOrEqual(best.start)
  }), { numRuns: HEAVY })
)

/**
 * A timetable the property below found the bug in, kept as its first example, as a random search finds one in about
 * a third of its runs: from beside Stop 1 to beside Stop 0, under half a kilometer apart
 */
const RIDES_AWAY = {
  feed: withIndexes({
    version: "test",
    start:   "2000-01-01",
    end:     "2099-12-31",
    routes:  [{ id: "R", name: "R", long: "Route", color: "#000000", text: "#FFFFFF" }],
    stops:   [
      { lat: 43.17454, lon: -70.88345, name: "Stop 0", id: "0" },
      { lat: 43.18083, lon: -70.881224, name: "Stop 1", id: "1" },
      { lat: 43.21465, lon: -70.966246, name: "Stop 2", id: "2" },
      { lat: 43.2094, lon: -70.93749, name: "Stop 3", id: "3" }
    ],
    services: { daily: { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] } },
    trips:    [
      { id: "T0", route: "R", service: "daily", headsign: "", shape: "", stops: [2, 1], times: [28941, 29242], arrivals: [28941, 29173], noDropOff: [1], timepoints: [] },
      { id: "T1", route: "R", service: "daily", headsign: "", shape: "", stops: [3, 1, 1, 2, 1, 0], times: [35465, 35517, 35868, 36227, 36567, 36892], arrivals: [35465, 35479, 35816, 36144, 36491, 36854], noPickup: [3], timepoints: [5] },
      { id: "T2", route: "R", service: "daily", headsign: "", shape: "", stops: [3, 3, 2], times: [31122, 31268, 31599], arrivals: [31122, 31255, 31511], timepoints: [2] },
      { id: "T3", route: "R", service: "daily", headsign: "", shape: "", stops: [1, 3, 0, 0, 2, 0], times: [26973, 27333, 27641, 27841, 28141, 28332], arrivals: [26973, 27245, 27630, 27799, 28125, 28301], timepoints: [] },
      { id: "T4", route: "R", service: "daily", headsign: "", shape: "", stops: [2, 3, 2, 2, 0], times: [39453, 39564, 39666, 39821, 39948], arrivals: [39453, 39538, 39628, 39754, 39873], noPickup: [3], noDropOff: [2, 4], timepoints: [0, 2] },
      { id: "T5", route: "R", service: "daily", headsign: "", shape: "", stops: [1, 0, 0], times: [31184, 31217, 31303], arrivals: [31184, 31184, 31273], timepoints: [] },
      { id: "T6", route: "R", service: "daily", headsign: "", shape: "", stops: [1, 2, 0, 1, 0, 2], times: [34526, 34896, 35125, 35270, 35399, 35565], arrivals: [34526, 34826, 35075, 35260, 35352, 35560], noPickup: [1, 2], noDropOff: [5], timepoints: [4, 5] },
      { id: "T7", route: "R", service: "daily", headsign: "", shape: "", stops: [0, 3, 1, 0], times: [28700, 28882, 29019, 29220], arrivals: [28700, 28872, 29006, 29188], noPickup: [1, 2], noDropOff: [2], timepoints: [] }
    ],
    shapes: {}
  }),
  from:  { lat: 43.18083, lon: -70.881896, name: "" },
  to:    { lat: 43.17456, lon: -70.888056, name: "" },
  start: BASE + 25883
}

test("[TRIP-03] no way by bus is offered that takes over half again as long as walking the whole way while walking most of it besides", () =>
  fc.assert(fc.property(scenario, ({ feed, from, to, start }) => {
    const walks = walksOf(feed)
    const { meters } = walks.between(from, to)
    for (const option of plan(feed, walks, buildRuns(feed, TODAY, []), from, to, start))
      expect(option.end - option.start <= 1.5 * walkSeconds(meters) || walkedOver(option) <= meters / 2).toBe(true)
  }), { numRuns: HEAVY, examples: [[RIDES_AWAY]] })
)

/** How long before the time asked a way there may arrive and still be one for that time, and not for a part of the day before it */
const BEFORE = 2 * 3600

/**
 * A timetable of one route running all day between two stops a few kilometers apart, a bus every so many minutes
 * from 6 AM to 11 PM, taking ten minutes
 */
const allDay = (every: number) =>
  withIndexes({
    version: "test",
    start: "2000-01-01",
    end: "2099-12-31",
    routes: [{ id: "R", name: "R", long: "Route", color: "#000000", text: "#FFFFFF" }],
    stops: [{ ...CENTER, id: "0", name: "Stop 0" }, { lat: CENTER.lat + 0.03, lon: CENTER.lon, id: "1", name: "Stop 1" }],
    services: { daily: { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] } },
    trips: Array.from({ length: Math.floor(17 * 60 / every) + 1 }, (_, i) => ({
      id: `T${i}`, route: "R", service: "daily", headsign: "", shape: "", timepoints: [],
      stops: [0, 1], times: [6 * 3600 + i * every * 60, 6 * 3600 + i * every * 60 + 600]
    })),
    shapes: {}
  })

test("[TRIP-05] to be there by a time hours ahead on a route running all day, every way offered gets there within two hours of it, none a part of the day earlier", () =>
  fc.assert(fc.property(fc.integer({ min: 10, max: 60 }), fc.integer({ min: 5 * 3600, max: 9 * 3600 }), fc.integer({ min: 6 * 3600, max: 12 * 3600 }), (every, at, ahead) => {
    const feed = allDay(every)
    const [from, to] = feed.stops.map(stop => ({ ...stop, name: "" }))
    const [now, by] = [BASE + at, BASE + at + ahead]
    const options = planBy(feed, walksOf(feed), buildRuns(feed, TODAY, []), from, to, by, now)
    // Buses run right up to the time asked, so there's always one within the window
    expect(options.length).toBeGreaterThan(0)
    for (const option of options)
      expect(option.end).toBeGreaterThanOrEqual(by - BEFORE)
  }), { numRuns: 50 })
)
