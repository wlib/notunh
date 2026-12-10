/** @jsxImportSource bruh/browser */

// A bus's page: its route, its stops still to come, from the one it's next at, with yours picked out, and saying
// you're on it; and asking about a bus you seem to be on. A bus that isn't reporting, or whose route the timetable
// hasn't, says only that

import { r } from "bruh/reactive"
import { MemoMap } from "bruh/components/misc"
import { runOf } from "../../transit/models/forecast.mts"
import { Minutes, ago } from "../../shell/intl.tsx"
import { RouteBadge, StopLink, Time, TimesFrom, route } from "./common.tsx"
import { state } from "../state/map.mts"
import { capture } from "../../shell/usage.tsx"
import { isSameList } from "../../shell/state.mts"
import { Head } from "./Pages.tsx"

// A stop the bus left this recently still shows, as it may just be pulling out
const JUST_LEFT = 30 // s
// Sooner than this, a stop shows how many minutes away it is rather than when
const SOON = 30 * 60 // s

/** Epoch milliseconds, ticking every second for "Last seen 5s ago" */
const second = r(Date.now())
setInterval(() => second.value = Date.now(), 1000)

export const BusView = ({ id }: { id: string }) => {
  const vehicle = r(() => state.vehicles.value.find(vehicle => vehicle.id === id))
  /** Its route, where it's reporting one the timetable has */
  const busRoute = r(() => vehicle.value?.route && state.feed.value.routesById.get(vehicle.value.route.id))
  const isRiding = r(() => state.riding.value === id)
  const run = r(() => runOf(state.runs.value, vehicle.value ?? { id }, state.now.value))
  /** The trip the bus is on, whose stops still to come are listed, by their positions in it */
  const trip = r(() => run.value?.trip)
  /**
   * The positions from the one the bus leaves soonest on, its next, as a source may predict its next pass of those
   * behind it, under the trip it's on now
   */
  const positions = r(() => {
    const current = run.value
    if (!current)
      return []
    const ahead = current.trip.stops.map((_, position) => position).filter(position => current.departures[position] >= state.now.value - JUST_LEFT)
    const next = ahead.reduce((soonest, position) => current.departures[position] < current.departures[soonest] ? position : soonest, ahead[0])
    return ahead.filter(position => position >= next)
  }, { isEqual: isSameList })
  /**
   * When the bus leaves each stop, from those still to come on never sooner than the one before, as times from several
   * sources may be out of order
   */
  const times = r(() => {
    const first = positions.value[0] ?? Infinity
    let latest = -Infinity
    return run.value?.departures.map((time, position) => position < first ? time : latest = Math.max(latest, time)) ?? []
  })
  /** Where an itinerary gets on this bus, if you're not on yet, and the stop it gets off at, by their positions */
  const ends = r(() => {
    const current = run.value
    const leg = current && state.itinerary.value?.legs.find(leg =>
      leg.kind === "ride" && leg.run.trip.id === current.trip.id && leg.run.base === current.base
    )
    return leg?.kind === "ride" ? [leg.fromPosition, leg.toPosition] : []
  }, { isEqual: isSameList })
  const isNext = r(() => ends.value[1] !== undefined && positions.value[0] === ends.value[1] && isRiding.value)

  /** A stop still to come: when the bus leaves it, in minutes while that's soon, and whether it's where you get on or off */
  const Stop = ({ position, stop }: { position: number, stop: number }) => {
    const time = r(() => times.value[position] ?? 0)
    /** Whole minutes till then while it's soon, none once it's come, so a tick redraws the time only as what it says changes */
    const soon = r(() => {
      const away = time.value - state.now.value
      return away >= SOON ? undefined : away <= 0 ? 0 : Math.max(1, Math.round(away / 60))
    })
    const isYours = r(() => position === ends.value[1])
    return (
      <li class={{ yours: isYours, past: r(() => ends.value[1] !== undefined && position > ends.value[1]) }}>
        <span class="bus-stop-time">
          {() => soon.value === undefined ? <Time seconds={time.value} /> : soon.value ? <Minutes value={soon.value} /> : "Now"}
        </span>
        <StopLink stop={stop} />
        {() => isYours.value && <span class="tag">Get off</span>}
        {() => position === ends.value[0] && !isRiding.value && <span class="tag">Get on</span>}
      </li>
    )
  }

  const Riding = () =>
    () => isRiding.value
      ? <button type="button" class="button" onclick={() => { state.ride(undefined); capture("bus_left") }}>I got off</button>
      : <button type="button" class="button primary" onclick={() => { state.ride(id); capture("bus_boarded", { suggested: false }) }}>I'm on this bus</button>

  return <>
    {() => {
      const shown = busRoute.value
      if (!shown)
        return <>
          <Head title="A bus" />
          <p class="muted">{vehicle.value ? "This bus is on a route the timetable doesn't have." : "This bus stopped reporting."}</p>
          {isRiding.value && <div class="view-actions"><Riding /></div>}
        </>
      const isOnlyRoute = r(() => state.shownRoutes.value.size === 1 && state.shownRoutes.value.has(shown.id))
      // Loops are often signed with the route's own name, which says nothing more
      const toward = run.value?.trip.headsign ?? vehicle.value?.dir?.dirNameShort
      return <>
        <Head kind={<><RouteBadge route={shown} />{toward && toward !== shown.long && <> toward {toward}</>}</>} title={shown.long} />
        <p class="view-facts">
          {() => isRiding.value ? "You're on this bus" : `Last seen ${ago(vehicle.value ? state.ageOf(vehicle.value, second.value) : 0)}`}
        </p>
        <div class="view-actions">
          <Riding />
          <button type="button" class="button" onclick={() => state.chosenRoutes.value = isOnlyRoute.peek() ? undefined : new Set([shown.id])}>
            {() => isOnlyRoute.value ? "Show all routes" : "Only this route"}
          </button>
        </div>
      </>
    }}
    {() => {
      const stops = trip.value?.stops
      // One that isn't reporting, or is somewhere the timetable isn't, has said so already
      if (!busRoute.value)
        return
      if (!stops)
        return <p class="muted">Which stops this bus has next isn't known.</p>
      return (
        <>
          {() => isNext.value && <p class="notice cue" role="status">Your stop is next</p>}
          <ol class="bus-stops">
            {/* Each stop's row is kept while it's still to come, so a tick only moves the times along */}
            <MemoMap items={positions}>
              {position => <Stop position={position} stop={stops[position]} />}
            </MemoMap>
          </ol>
          <TimesFrom>{() => !run.value?.isLive && <p class="view-foot muted">From the schedule until the bus starts this trip</p>}</TimesFrom>
        </>
      )
    }}
  </>
}

/** Asks about a bus you seem to be on, atop whatever the sheet shows */
export const RideSuggestion = () =>
  () => {
    const id = state.suggested.value
    const routeId = id && state.vehicles.value.find(vehicle => vehicle.id === id)?.route?.id
    if (!id || !routeId || !state.feed.value.routesById.has(routeId))
      return
    const busRoute = route(routeId)
    return (
      <div class="ride-suggestion" role="status">
        <RouteBadge route={busRoute} />
        <span>On the {busRoute.long}?</span>
        <button type="button" class="button" onclick={() => { state.ride(id); capture("bus_boarded", { suggested: true }) }}>Yes</button>
        <button type="button" class="button" onclick={() => state.decline(id)}>No</button>
      </div>
    )
  }
