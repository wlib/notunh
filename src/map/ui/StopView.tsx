/** @jsxImportSource bruh/browser */

// A stop's page: its next buses, as forecast, a row for each route's way from it, each with its next departures, live
// where the map is following the bus, and opening that bus, or the route where none is followed. A route that runs by
// headway with no bus followed shows how often its buses come and how soon the next likely does instead, as its
// timetable says nothing of when they actually will, until its last few buses, whose times it shows. A place's page
// shows the stop nearest it the same way, in brief

import { type Read, r } from "bruh/reactive"
import { canBoard } from "../../transit/feed.mts"
import type { Run } from "../../transit/models/forecast.mts"
import { waitEstimate } from "../../transit/models/estimates.mts"
import { List, Minutes } from "../../shell/intl.tsx"
import { NoBuses, RouteBadge, Time, TimesFrom, keeping, minutes, route } from "./common.tsx"
import { isSameList } from "../../shell/state.mts"
import { state } from "../state/map.mts"
import { Head, directions, share } from "./Pages.tsx"
import { pickRoute } from "./Buses.tsx"

const SCHEDULE_HOURS = 3
// Sooner than this, a departure shows how many minutes away it is rather than when
const SOON = 30 * 60 // s
const SHOWN = 3
// A route running by headway with this few buses left in the next few hours, its last of the night, as none runs a gap
// that long, shows their times, as how often its buses come no longer says when the last one goes
const LAST_FEW = 2

/**
 * Each route's departures from a stop in the next few hours, by where they're headed, soonest first, its soonest way
 * first, with the bus of its soonest live one, followed
 */
export const departuresFrom = (stop: number) =>
  r(() => {
    const byWay = new Map<string, { time: number, run: Run }[]>()
    for (const run of state.runs.value)
      run.trip.stops.forEach((s, position) => {
        const time = run.departures[position]
        const way = `${run.trip.route}\n${run.trip.headsign}`
        if (s === stop && canBoard(run.trip, position) && time >= state.now.value && time < state.now.value + SCHEDULE_HOURS * 3600)
          byWay.set(way, [...byWay.get(way) ?? [], { time, run }])
      })
    return [...byWay.values()]
      .map(times => {
        const sorted = times.sort((a, b) => a.time - b.time)
        const { route: id, headsign, timepoints } = sorted[0].run.trip
        const isHeadway = !timepoints.length
        const live = sorted.filter(({ run }) => run.isLive)
        // A route running by headway with no bus followed here soon has only its usual frequency to go on, until its last
        const isLast = isHeadway && !live.length && sorted.length <= LAST_FEW
        const wait = isHeadway && !live.length && !isLast ? waitEstimate(state.model.value, id, state.now.value) : undefined
        return { route: route(id), headsign, shown: wait ? [] : sorted.slice(0, SHOWN), wait, isLast, bus: live[0]?.run.vehicle }
      })
      .sort((a, b) => (a.shown[0]?.time ?? state.now.value + (a.wait?.wait ?? 0)) - (b.shown[0]?.time ?? state.now.value + (b.wait?.wait ?? 0)))
  })

/** A departure: how soon, or when */
export const Soon = ({ time }: { time: number }) =>
  time - state.now.peek() < SOON ? <Minutes value={Math.max(1, minutes(time - state.now.peek()))} /> : <Time seconds={time} />

/** Opens a way's bus, where one's followed, else its route, picked out on Buses */
const openWay = (route: string, bus: string | undefined) => {
  if (bus)
    return state.go({ kind: "bus", id: bus })
  pickRoute(route)
  state.go({ kind: "buses" })
}

/** A way from a stop, as its row is kept by: the route and where it's headed */
const wayOf = ({ route, headsign }: Departures) =>
  `${route.id}\n${headsign}`

type Departures = ReturnType<typeof departuresFrom>["value"][number]

/** A way's line: its badge and where it's headed, and its next times as they move, which opens its bus or its route */
const WayRow = ({ departures }: { departures: Read<Departures> }) => {
  const { route, headsign } = departures.peek()
  return (
    <li>
      <button type="button" onclick={() => openWay(route.id, departures.peek().bus)}>
        <RouteBadge route={route} />
        <span class="arrival-direction">{headsign}</span>
        {() => {
          const { shown, wait, isLast } = departures.value
          return wait
            ? <span class="arrival-times muted">
              Every <Minutes value={minutes(wait.headway)} />, half the time within <Minutes value={minutes(wait.wait)} />
            </span>
            : <span class={{ "arrival-times": true, muted: !shown[0].run.isLive }}>
              {shown[0].run.isLive && <span class="dot" title="Live" />}
              {isLast && "Last "}
              <List type="unit" items={shown.map(({ time }) => isLast ? <Time seconds={time} /> : <Soon time={time} />)} />
            </span>
        }}
      </button>
    </li>
  )
}

/**
 * A stop's departures, a line per route's way: its badge, where it's headed, and its next times, live where a bus is
 * followed, opening that bus's page, else the route's on Buses. Each way's row is kept as the times move, so a live
 * bus's every few seconds doesn't make the list anew under a tap
 */
export const Arrivals = ({ stop }: { stop: number }) => {
  const departures = departuresFrom(stop)
  const ways = r(() => departures.value.map(wayOf), { isEqual: isSameList })
  const rows = keeping<string>()
  /** A way's departures as they move, as they last were once it's gone, till its row is ended with the list's redraw */
  const following = (way: string) => {
    let last = departures.peek().find(each => wayOf(each) === way)!
    return r(() => last = departures.value.find(each => wayOf(each) === way) ?? last)
  }
  const list =
    <ul class="arrivals">
      {() => rows(row => ways.value.map(way => row(way, () => <WayRow departures={following(way)} />)))}
    </ul>
  return () => ways.value.length
    ? <>
        {list}
        <TimesFrom><p class="view-foot muted"><span class="dot" /> Live from the bus, the rest from the schedule or how often buses come</p></TimesFrom>
      </>
    : <NoBuses>No buses in the next few hours.</NoBuses>
}

export const StopView = ({ id }: { id: string }) =>
  () => {
    const index = state.feed.value.stops.findIndex(stop => stop.id === id)
    const stop = state.feed.value.stops[index]
    if (!stop)
      return <><Head title={`Stop ${id}`} /><p class="muted">No such stop in the timetable.</p></>
    const { name, lat, lon } = stop
    state.focusAt({ kind: "stop", id }, { place: { lat, lon, name }, label: name })
    return <>
      <Head kind={`Stop ${id}`} title={name} />
      <div class="view-actions">
        <button type="button" class="button primary" onclick={() => directions({ lat, lon, name }, name)}>Directions</button>
        <button type="button" class="button" onclick={() => share(name)}>Share</button>
      </div>
      <Arrivals stop={index} />
    </>
  }
