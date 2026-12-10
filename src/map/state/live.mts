// The clock and live data: Umo's buses and predictions, the buses as the map follows them, and the day's runs as
// forecast from them. Reactive values only, no DOM

import { r, watch } from "bruh/reactive"
import { poll } from "bruh/time"
import { hasEnded, isServiceActive } from "../../transit/feed.mts"
import { type Vehicle, STALE_VEHICLE_SECONDS, fetchVehicles, fetchPredictions, forecastOf } from "../../transit/observations/umo.mts"
import { NO_FORECAST } from "../../transit/observations/predictions.mts"
import { buildRuns } from "../../transit/models/forecast.mts"
import { type Fixed, drawing, follow } from "./following.mts"
import type { MapData } from "./data.mts"
import { LIVE, backingOff, reported } from "../../shell/observed.mts"
import { TICK_MS, now as clock, isVisible, today, visibleSince } from "../../shell/lifecycle.mts"
import { isSameList } from "../../shell/state.mts"

const VEHICLE_POLL_MS    = 5_000
const PREDICTION_POLL_MS = 30_000
// Predictions older than this, from a poll that's been failing, say nothing about where buses are now
const PREDICTIONS_FRESH_MS = 3 * PREDICTION_POLL_MS

/** Live data for the map's bundled timetable and model, polled while the page is in view, until its scope is disposed */
export const createLive = ({ feed, model }: MapData) => {
  /** The shell's clock in epoch seconds, as the planner compares it with the timetable */
  const now = r(() => clock.value / 1000)

  const runningToday = r(() =>
    new Set(
      feed.value.trips
        .filter(trip => isServiceActive(feed.value.services[trip.service], today.value))
        .map(trip => trip.route)
    )
  )

  /** The timetable's last day, once today is past it, when its having no buses says nothing of whether any run */
  const timetableEnded = r(() => hasEnded(feed.value, today.value) ? feed.value.end : undefined)

  /**
   * Umo's vehicles as last listed, asked for every 5 s while the page is in view, less often while it's failing, and
   * how asking for them is going
   */
  const listed = poll(r(), backingOff(reported((_, signal) => fetchVehicles(signal))), { active: isVisible, every: VEHICLE_POLL_MS, ...LIVE })
  /** Whether the last ask of Umo for its vehicles failed */
  const isListFailing = r(() => listed.error.value !== undefined)
  /** Every vehicle as Umo last listed it */
  const reports = r(() => listed.last.value?.value ?? [])
  /** Epoch milliseconds of the last successful vehicles update */
  const lastUpdate = r(() => listed.last.value?.received)

  /** Seconds since a vehicle reported, as of an epoch millisecond, counting on from when Umo said so */
  const ageOf = (vehicle: Vehicle, at: number) =>
    vehicle.secsSinceReport + Math.max(0, at - (lastUpdate.value ?? at)) / 1000

  /**
   * Milliseconds Umo has gone unheard while we've been listening, which is only while the page is in view, so
   * coming back gives it a moment to answer before anything is given up on
   */
  const silence = r(() =>
    visibleSince.value === undefined
      ? 0
      : clock.value - Math.max(lastUpdate.value ?? -Infinity, visibleSince.value)
  )

  /**
   * Whether Umo has failed to answer from the start, or stopped answering for a while since we've been looking. It
   * stays set until Umo answers again, so going away and coming back doesn't forget it
   */
  const isLiveDown = r(false)
  watch(() => {
    if (lastUpdate.value === undefined ? isListFailing.value : silence.value > 3 * VEHICLE_POLL_MS + TICK_MS)
      isLiveDown.value = true
  })
  watch([listed.last, isListFailing], () => {
    if (!isListFailing.value && listed.last.value !== undefined)
      isLiveDown.value = false
  })

  /**
   * Buses still reporting. The rest are parked or off duty, and drop off as they age, even when Umo can't be reached,
   * though only once it's had a chance to answer. Only a change in which buses those are reaches what depends on them
   */
  const vehicles = r(() => {
    // Silence is negative for a moment on coming back, before the clock catches up
    const unheard = Math.max(0, silence.value) / 1000
    return reports.value.filter(vehicle =>
      (isLiveDown.value ? ageOf(vehicle, clock.value) : vehicle.secsSinceReport + unheard) < STALE_VEHICLE_SECONDS
    )
  }, { isEqual: isSameList })

  /** Live buses on routes in the timetable, which are the ones drawn on the map, by route */
  const liveCounts = r(() => {
    const counts = new Map<string, number>()
    for (const { route } of vehicles.value)
      if (route && feed.value.routesById.has(route.id))
        counts.set(route.id, (counts.get(route.id) ?? 0) + 1)
    return counts
  })

  // Predictions only matter for routes with a bus out; the schedule covers the rest
  const predictionPairs = r(() => [
    ...new Map(
      feed.value.trips.flatMap(trip =>
        // Nothing departs a trip's last stop
        trip.stops.slice(0, -1).map(stop => {
          const pair = { route: trip.route, stop: feed.value.stops[stop].id }
          return [`${pair.route}:${pair.stop}`, pair] as const
        })
      )
    ).values()
  ])

  // Keyed by the sorted route ids, so that a new bus going out refreshes right away, and nothing else does
  const liveRoutes = r(() => [...liveCounts.value.keys()].sort().join(" "))
  /** The stops of the routes with a bus out, the same list until those routes change */
  const pairs = r(() => {
    const routes = new Set(liveRoutes.value.split(" "))
    return predictionPairs.value.filter(pair => routes.has(pair.route))
  }, { isEqual: (a, b) => isSameList(a, b, (a, b) => a.route === b.route && a.stop === b.stop) })

  /**
   * Umo's predictions as last answered, asked for every 30 s while the page is in view and any bus is out, less often
   * while it's failing, and at once for another set of routes out
   */
  const asked = poll(pairs, backingOff(reported(fetchPredictions)), { active: r(() => isVisible.value && pairs.value.length > 0), every: PREDICTION_POLL_MS, ...LIVE })
  /** What Umo forecasts while its predictions are fresh, and nothing once they've gone stale, so the schedule stands in */
  const forecast = r(() => {
    const last = asked.last.value
    return pairs.value.length && last && clock.value - last.received <= PREDICTIONS_FRESH_MS ? forecastOf(last.value, last.received / 1000) : NO_FORECAST
  })

  /**
   * Settled once Umo has answered for the buses and, with any out, for their predictions, or can't be reached, so a
   * trip planned then is as live as it's going to be
   */
  const heard = new Promise<void>(resolve => {
    const stop = watch(() => {
      const isAnswered = lastUpdate.value !== undefined && (asked.last.value !== undefined || asked.error.value !== undefined || !liveRoutes.value)
      if (isAnswered || isLiveDown.value) {
        resolve()
        stop()
      }
    })
  })

  /** Every bus with the one you're on where your phone puts it, when riding.mts has it there */
  const fused = r<Fixed[]>()
  /** The buses as the map follows them, where the location model has them */
  const { followed, sightings } = follow(feed, model, r(() => fused.value ?? vehicles.value))

  const runs = r(() => buildRuns(feed.value, today.value, forecast.value, model.value, sightings.value))
  /** The buses as the map draws them, each along its course */
  const drawn = drawing(model, followed, runs)

  return { now, runningToday, timetableEnded, lastUpdate, forecast, ageOf, isLiveDown, heard, vehicles, liveCounts, fused, followed, sightings, runs, drawn }
}
