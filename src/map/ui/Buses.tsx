/** @jsxImportSource bruh/browser */

// The buses: how many are live, and every route, to show or hide on the map and to pick one out, a page from the
// status in the home's header

import { r } from "bruh/reactive"
import { Count, Counted, Day } from "../../shell/intl.tsx"
import { toggled } from "../../shell/state.mts"
import { RouteBadge, route } from "./common.tsx"
import { state } from "../state/map.mts"
import { capture } from "../../shell/usage.tsx"
import { Head } from "./Pages.tsx"

/** Picks a route out on the map, showing it too where it's hidden */
export const pickRoute = (id: string) => {
  state.pickedRoute.value = id
  if (!state.shownRoutes.peek().has(id))
    state.chosenRoutes.value = new Set([...state.shownRoutes.peek(), id])
  capture("route_picked", { route: id })
}

/**
 * Every route, shown on the map or not, and which is picked out, each with how many of its buses are live, or with
 * none, whether it runs today, as only that's known while Umo can't be reached
 */
const RouteList = () =>
  <ul class="routes" aria-label="Routes">
    {() => state.feed.value.routes.map(({ id, long }) => {
      const count = r(() => state.liveCounts.value.get(id) ?? 0)
      const isRunning = r(() => state.runningToday.value.has(id))
      const isPicked = r(() => state.pickedRoute.value === id)
      return (
        <li class={{ "not-running": r(() => !isRunning.value) }}>
          <label class="check">
            <input
              type="checkbox"
              aria-label={`Show ${long}`}
              checked={r(() => state.shownRoutes.value.has(id))}
              onchange={() => {
                state.chosenRoutes.value = toggled(state.shownRoutes.peek(), id)
                capture("route_toggled", { route: id, shown: state.shownRoutes.peek().has(id) })
              }}
            />
          </label>
          <button
            type="button"
            aria-pressed={r(() => isPicked.value ? "true" : "false")}
            onclick={() => isPicked.peek() ? state.pickedRoute.value = undefined : pickRoute(id)}
          >
            <RouteBadge route={route(id)} />
            <span>{long}</span>
            <span class="route-status">
              {() =>
                count.value            ? <><Count value={count.value} /> live</> :
                !isRunning.value       ? "Not today" :
                state.isLiveDown.value ? "Running today" :
                                         "None out now"
              }
            </span>
          </button>
        </li>
      )
    })}
  </ul>

/** How live the buses are, in a few words, and that the timetable has run out once it has */
export const Status = () => {
  // Only buses on the routes the map shows, so the two agree, and as a number, so the header only redraws when
  // the count changes rather than with every poll
  const count = r(() =>
    [...state.liveCounts.value].reduce((total, [route, live]) => total + (state.shownRoutes.value.has(route) ? live : 0), 0)
  )
  return (
    <span class="status">
      {() => {
        if (state.isLiveDown.value)
          return "Live updates unavailable"
        if (state.lastUpdate.value === undefined)
          return "Connecting…"
        return <><span class="dot" /><Counted value={count.value} one="bus live" other="buses live" /></>
      }}
      {() => state.timetableEnded.value && <> · timetable ended <Day of={state.timetableEnded.value} month="short" day="numeric" /></>}
    </span>
  )
}

export const BusesView = () => <>
  <Head title="Buses" />
  <p class="view-facts"><Status /></p>
  <RouteList />
</>
