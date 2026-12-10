/** @jsxImportSource bruh/browser */

import type { BruhChild } from "bruh/browser"
import { Scope, getScope, runIn, untrack } from "bruh/reactive"
import { type Route, routeLabel } from "../../transit/feed.mts"
import { ClockTime, Day } from "../../shell/intl.tsx"
import { state } from "../state/map.mts"
import type { Place } from "../../places/search.mts"
import { walkAllowance, walkSeconds } from "../../routing/walks.mts"
import { WALK_FARTHEST } from "../../routing/plan.mts"

export const route = (id: string) => state.feed.peek().routesById.get(id)!

/** Epoch seconds, as plans and schedules count time */
export const Time = ({ seconds }: { seconds: number }) =>
  <ClockTime at={new Date(seconds * 1000)} />

/** Whole minutes in some seconds, at least one */
export const minutes = (seconds: number) =>
  Math.max(1, Math.round(seconds / 60))

export const RouteBadge = ({ route }: { route: Route }) =>
  <span class="route-badge" style={{ "background-color": route.color, "color": route.text }}>
    {routeLabel(route)}
  </span>

/** A stop's name, by its index in the timetable, which opens its page */
export const StopLink = ({ stop }: { stop: number }) =>
  <button type="button" class="stop-link" onclick={() => state.go({ kind: "stop", id: state.feed.peek().stops[stop].id })}>
    {state.feed.peek().stops[stop].name}
  </button>

/**
 * What's said where a stop or a trip has no buses: none soon, as given, or past the timetable's last day, that it's
 * run out, as its having no buses then says nothing of whether any run
 */
export const NoBuses = ({ children }: { children: BruhChild }) =>
  () => {
    const ended = state.timetableEnded.value
    return (
      <p class="muted">
        {ended ? <>UNH's bus timetable ran out after <Day of={ended} month="short" day="numeric" />, so no times are known until it publishes the next.</> : children}
      </p>
    )
  }

/** A page's word on where its times are from, as given, or while Umo can't be reached, that they're the schedule's */
export const TimesFrom = ({ children }: { children?: BruhChild }) =>
  () => state.isLiveDown.value ? <p class="view-foot muted">Live updates unavailable · times from the schedule</p> : children

/** Epoch ms, as the page's clock ticks, followed */
export const nowMs = () =>
  state.now.value * 1000

/** The walk to a place from where you are, while that's known and it's no further than anyone walks (WALK_FARTHEST) */
const walkFromYou = (place: Place | undefined) => {
  const fix = state.location.value
  const walk = fix && place ? state.walks.value.between({ lat: fix.lat, lon: fix.lon }, place) : undefined
  return walk && walkSeconds(walk.meters) <= WALK_FARTHEST ? walk : undefined
}

/** Seconds to walk to a place from where you are, as a walk's minutes are said, while that's known (walkFromYou) */
export const walkTo = (place: Place | undefined) => {
  const walk = walkFromYou(place)
  return walk && walkSeconds(walk.meters)
}

/**
 * Epoch ms to leave walking from where you are to be at a place by epoch ms `by`: the walk's allowance before, as
 * Directions and a reminder leave, while the walk's known (walkFromYou)
 */
export const leaveFor = (place: Place | undefined, by: number) => {
  const walk = walkFromYou(place)
  return walk && by - walkAllowance(walk.meters, walk.via) * 1000
}

/**
 * What a list draws, kept by key from one drawing to the next, so a row stays the one element, with its focus and
 * whatever it shows, while the list around it is drawn again: `keep(draw)` draws once, `draw` asking for each row by
 * its key, which makes it only the first time, in a scope of its own under the one this is made in; a key asked for
 * again in one drawing, as an event listed twice, is a row of its own each time; a row a drawing leaves out is ended.
 * A list drawn as a function (not `r(() => …)`) draws in the scope it's shown in, so what it makes between rows ends
 * with it
 */
export const keeping = <K,>() => {
  type Kept = { node: BruhChild, scope: Scope }
  const owner = getScope() ?? null
  let kept = new Map<K, Kept[]>()
  return <T,>(draw: (row: (key: K, make: () => BruhChild) => BruhChild) => T): T => {
    const drawn = new Map<K, Kept[]>()
    const result = draw((key, make) => {
      const rows = drawn.get(key) ?? []
      drawn.set(key, rows)
      let found = kept.get(key)?.[rows.length]
      if (!found) {
        const scope = new Scope(owner)
        found = { node: runIn(scope, () => untrack(make)), scope }
      }
      rows.push(found)
      return found.node
    })
    for (const [key, rows] of kept)
      for (const { scope } of rows.slice(drawn.get(key)?.length ?? 0))
        scope.dispose()
    kept = drawn
    return result
  }
}

/** A serial for each object a key is made from, by identity */
const serials = new WeakMap<object, number>()
let serial = 0

/**
 * A row's key from what it's drawn from, for `keeping`: the same values and the very same objects give the same key,
 * so a row stays while it's drawn from the same things, and is made again once newer data, a release's events or the
 * courses, gives it another object to draw
 */
export const keyFrom = (...parts: unknown[]) =>
  parts.map(part => typeof part === "object" && part !== null || typeof part === "function"
    ? `#${serials.get(part) ?? (serials.set(part, ++serial), serial)}`
    : JSON.stringify(part) ?? String(part)).join(" ")
