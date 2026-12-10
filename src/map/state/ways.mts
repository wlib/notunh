// The itineraries shown grouped by the way they go, so the same way at other times is a line under one card rather
// than a card each. The planner's options and their ranking are left as they are (src/routing/plan.mts)

import { type Itinerary, walkKey } from "../../routing/plan.mts"
import { groupBy } from "../../shared/group.mts"

/**
 * Identifies the way an itinerary goes whichever buses it catches: the routes it rides, the stops it gets on and off
 * at, and the places it walks between. Unlike wayKey, departures of the same way at other times share it
 */
export const patternKey = (itinerary: Itinerary) =>
  itinerary.legs
    .map(leg => {
      if (leg.kind === "walk")
        return walkKey(leg)
      const { trip } = leg.run
      return `${trip.route}:${trip.stops[leg.fromPosition]}-${trip.stops[leg.toPosition]}`
    })
    .join(" ")

/** Itineraries ranked best first, grouped by the way they go, each group best first and in the order of its best */
export const byPattern = (itineraries: Itinerary[]) =>
  [...groupBy(itineraries, patternKey).values()]

/**
 * The departures of a way other than the one shown, soonest first, one a minute of the clock, as that's how they read:
 * of two leaving in the same minute, the better ranked, and none in the shown one's minute
 */
export const othersOf = (departures: Itinerary[], shown: Itinerary) => {
  const minuteOf = (departure: Itinerary) => Math.floor(departure.start / 60)
  const byMinute = new Map<number, Itinerary>()
  for (const departure of departures)
    if (minuteOf(departure) !== minuteOf(shown) && !byMinute.has(minuteOf(departure)))
      byMinute.set(minuteOf(departure), departure)
  return [...byMinute.values()].sort((a, b) => a.start - b.start)
}
