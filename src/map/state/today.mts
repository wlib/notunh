// Today on the map: the official events the build bundled and the public pins the Worker lists, as one list of
// events (src/social/event.mts), and those with a place the map knows and a time as pins to draw: a pin whose time is
// still to pick is listed, but isn't anywhere at any time yet (src/social/marks.mts). Reactive values only, no DOM

import { r, watch } from "bruh/reactive"
import type { Read } from "bruh/reactive"
import { type Event, type EventsData, type Pin, PINS_AHEAD, WEEK, daysFrom, placeOf, today as todayOf } from "../../social/event.mts"
import { isUnset } from "../../social/marks.mts"
import * as api from "../../social/browser/api.mts"
import type { Place } from "../../places/search.mts"
import type { MapData } from "./data.mts"
import { today } from "../../shell/lifecycle.mts"
import { localDay } from "../../shared/time.mts"
import { isSameList } from "../../shell/state.mts"

/** An event with the place the map puts it at */
export type Placed = { event: Event, place: Place }

export const createToday = ({ events, gazetteer, now }: Pick<MapData, "events" | "gazetteer"> & { now: Read<number> }) => {
  /** The public pins the Worker lists from today for the weeks the home shows, as last heard; none until it answers, and none while offline */
  const listed = r<Pin[]>([])

  /** Asks the Worker for the public pins from today, keeping what it had if that fails */
  const refresh = () =>
    api.pinsFrom(today.peek(), PINS_AHEAD).then(pins => listed.value = pins, () => {})

  // Once as the map loads, and again each day
  watch([today], () => void refresh())

  /** Everything on today, soonest first: the build's events and the pins listed, those long over left out */
  const list = r((): (Event | Pin)[] => todayOf<Event | Pin>([...(events.value as EventsData).events, ...listed.value], now.value * 1000))

  /**
   * The week from today, each day with what's on it, those with nothing included: the week's page, and the days the
   * home shows ahead of today. Made again as the clock moves, as today's list is
   */
  const week = r(() => daysFrom<Event | Pin>([...(events.value as EventsData).events, ...listed.value], now.value * 1000, localDay(now.value * 1000), WEEK), {
    isEqual: (a, b) => a.length === b.length && a.every((listed, i) => listed.day === b[i].day && isSameList(listed.events, b[i].events))
  })

  /** Those with a time, and a place the map knows, where the map draws them */
  const placed = r((): Placed[] => list.value.flatMap(event => {
    const place = isUnset(event) ? undefined : placeOf(gazetteer.value, event.place)
    return place ? [{ event, place }] : []
  }))

  return { todayList: list, todayPlaced: placed, week, pins: listed, refreshPins: refresh }
}
