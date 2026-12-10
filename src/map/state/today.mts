// Today on the map: the official events the build bundled and the pins the Worker lists, the public ones and this
// device's own and those it's going to, as one list of events (src/social/event.mts), and those with a place the map
// knows and a time as pins to draw: a pin whose time is still to pick is listed, but isn't anywhere at any time yet
// (src/social/marks.mts), and nor is an event placed at the whole campus. Reactive values only, no DOM

import { r, watch } from "bruh/reactive"
import { every, whileOnline } from "bruh/time"
import type { Read } from "bruh/reactive"
import { type Event, type EventsData, type Pin, PINS_AHEAD, WEEK, daysFrom, isCampusWide, placeOf, today as todayOf } from "../../social/event.mts"
import { isUnset } from "../../social/marks.mts"
import * as api from "../../social/browser/api.mts"
import type { Place } from "../../places/search.mts"
import type { MapData } from "./data.mts"
import { today } from "../../shell/lifecycle.mts"
import { inView } from "../../shell/observed.mts"
import { missing } from "../../shell/build.mts"
import { localDay } from "../../shared/time.mts"
import { isSameList } from "../../shell/state.mts"

/** ms between asks for the pins while the Worker's failing to answer */
const PINS_RETRY_MS = 30_000

/** An event with the place the map puts it at */
export type Placed = { event: Event, place: Place }

export const createToday = ({ events, gazetteer, now }: Pick<MapData, "events" | "gazetteer"> & { now: Read<number> }) => {
  /**
   * The pins the Worker lists from today for the weeks the home shows, as last heard: the public ones, and this
   * device's own and those it's going to, as it has them; none until it answers, and none while offline
   */
  const listed = r<Pin[]>([])

  /** Whether the Worker's last answer for the pins failed, which the home and the week say, and which asks again */
  const isPinsFailing = r(false)

  /** Asks the Worker for the pins from today, keeping what it had if that fails */
  const refresh = () =>
    api.pinsFrom(today.peek(), PINS_AHEAD).then(pins => {
      listed.value = pins
      isPinsFailing.value = false
    }, () => isPinsFailing.value = true)

  // Once as the map loads, and again each day, and while it's failing, every so often the page is in view and online
  watch([today], () => void refresh())
  watch([isPinsFailing], () => isPinsFailing.value ? inView(whileOnline(every(PINS_RETRY_MS)))(() => void refresh()) : undefined)

  /**
   * Whether UNH's events couldn't load, so the map started with its stand-in of none (data.mts, build.mts's `missing`)
   * and a day's list is only the pins: the home and the week say so rather than read as a quiet week
   */
  const isEventsMissing = r(() => missing.value.includes("events"))

  /** Everything on today, soonest first: the build's events and the pins listed, those long over left out */
  const list = r((): (Event | Pin)[] => todayOf<Event | Pin>([...(events.value as EventsData).events, ...listed.value], now.value * 1000))

  /**
   * The week from today, each day with what's on it, those with nothing included: the week's page, and the days the
   * home shows ahead of today. Made again as the clock moves, as today's list is
   */
  const week = r(() => daysFrom<Event | Pin>([...(events.value as EventsData).events, ...listed.value], now.value * 1000, localDay(now.value * 1000), WEEK), {
    isEqual: (a, b) => isSameList(a, b, (a, b) => a.day === b.day && isSameList(a.events, b.events))
  })

  /** Those with a time, and a place the map knows, where the map draws them */
  const placed = r((): Placed[] => list.value.flatMap(event => {
    const place = isUnset(event) || isCampusWide(gazetteer.value, event.place) ? undefined : placeOf(gazetteer.value, event.place)
    return place ? [{ event, place }] : []
  }))

  return { todayList: list, todayPlaced: placed, week, pins: listed, refreshPins: refresh, isPinsFailing, isEventsMissing }
}
