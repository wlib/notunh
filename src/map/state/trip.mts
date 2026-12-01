// The trip being planned, from and to where, its itineraries, and you along it: reactive values only, no DOM

import { r, watch } from "bruh/reactive"
import { ridePath } from "../../transit/shapes.mts"
import { type Progress, type Walk, type Walks, isOffPath, walkOn, walkSeconds } from "../../routing/walks.mts"
import { type Itinerary, type WalkLeg, HORIZON, STICKINESS, cost, isSameItinerary, isWalkOffered, plan, planBy, walkBy, walkOnly, wayKey } from "../../routing/plan.mts"
import type { Place } from "../../places/search.mts"
import { buildingAt } from "../../places/buildings.mts"
import { placeOf } from "../../social/event.mts"
import { type Visit, queryOf } from "../../shared/visit.mts"
import { bestOf } from "../../reminders/reminder.mts"
import { type Line, sliceLine, toLine } from "../../geo/lines.mts"
import { distance } from "../../geo/projection.mts"
import type { MapData } from "./data.mts"
import type { createLocation } from "./location.mts"
import type { createLive } from "./live.mts"
import type { createRiding } from "./riding.mts"
import { isNewVisit, today } from "../../shell/lifecycle.mts"
import { store, stored } from "../../shell/state.mts"
import { synced } from "../../shell/sync.mts"
import { byPattern } from "./ways.mts"
import { hhmm, nextAt } from "../../shared/time.mts"

const isPlace = (value: unknown): value is Place => {
  const { lat, lon, name }: { lat?: unknown, lon?: unknown, name?: unknown } = Object(value)
  return typeof lat === "number" && typeof lon === "number" && typeof name === "string"
}

/** A trip saved, as a goal: a place, and a time of day on Durham's clock to be there by, synced (src/shell/sync.mts) */
export type Goal = Place & { by: string }

const isGoal = (value: unknown): value is Goal =>
  isPlace(value) && /^\d\d:\d\d$/.test(String((value as { by?: unknown }).by))


// The trip being planned is kept for the rest of the visit (src/shell/lifecycle.mts), so the page reloading for newer
// code picks it back up, but the map opened anew, or after long enough away for a fresh start, has none chosen. That
// it's kept at all, planned or not, is how the home page knows this device has had the map (index.html.tsx)
const TRIP = "map-trip"
const REPLAN_M = 50 // m moved before a trip from or to you is planned again

/** A leg's way as the map draws it: a ride's shape, or a walk, which may be a straight line's estimate */
export type LegPath = Pick<Walk, "coordinates" | "via">

/**
 * The trip being planned, from and to where, its itineraries, and you along it, kept for the rest of the visit. It
 * starts from you until another start is chosen. A link to a building in the page's address plans a trip there. It's
 * kept and followed until its scope is disposed
 */
export const createTrip = (
  { feed, walks, buildings, gazetteer, now, runs, riding, location, currentLocation, locationProblem, permission }:
    MapData & ReturnType<typeof createLocation> & ReturnType<typeof createLive> & ReturnType<typeof createRiding>
) => {
  const trip: { day?: unknown, from?: unknown, to?: unknown, by?: unknown, selected?: unknown } = isNewVisit ? {} : Object(stored(TRIP))
  const isTripToday = trip.day === today.peek()

  const from = r(isTripToday && isPlace(trip.from) ? trip.from : undefined)
  const to = r(isTripToday && isPlace(trip.to) ? trip.to : undefined)
  /** Whether the trip starts from you, wherever you are, as it does until another start is chosen or the field cleared */
  const isFromYou = r(!from.peek() || from.peek()!.isYou === true)
  // A start chosen says whether it's you; clearing the field says so of its own (ui/Search.tsx)
  watch([from], () => {
    if (from.value)
      isFromYou.value = from.value.isYou === true
  })
  /**
   * Whether the trip's start shows as you, found or still to be found: from you, where the page may have your
   * location. Denied, the start is left for you to choose
   */
  const startsFromYou = r(() => isFromYou.value && permission.value !== "denied")
  /** Epoch seconds to get there by, or undefined to leave now and get there soonest. One kept that's already past is no time to plan for */
  const by = r(isTripToday && typeof trip.by === "number" && trip.by > now.peek() ? trip.by : undefined)
  /** The wayKey of the chosen itinerary, which stays chosen as its times change and as you walk, or "walk" */
  const selected = r(isTripToday && typeof trip.selected === "string" ? trip.selected : undefined)
  watch(() => {
    store(TRIP, { day: today.peek(), from: from.value, to: to.value, by: by.value, selected: selected.value })
  })

  /**
   * The ways there by bus from a place to another, as of now: the best leaving now, or with a time to get there by,
   * the best that make it, else, as none does, the best leaving now. Those `shown` last time keep their place while
   * they hold up
   */
  const plansFor = (from: Place, to: Place, by: number | undefined, shown: Itinerary[] = []): Itinerary[] => {
    const inTime = by === undefined ? [] : planBy(feed.value, walks.value, runs.value, from, to, by, now.value, shown)
    return inTime.length ? inTime : plan(feed.value, walks.value, runs.value, from, to, now.value, shown)
  }

  /** Walking the whole way, leaving now, or with a time to get there by, so as to be there then, its allowance left */
  const walkingTo = (from: Place, to: Place, by: number | undefined) =>
    by === undefined ? walkOnly(walks.value, from, to, now.peek()) : walkBy(walks.value, from, to, by)

  /** The options last planned, and for which trip, which stay shown while they hold up as the forecast shifts, and whether the walk led them */
  let shown: { from?: Place, to?: Place, by?: number, options: Itinerary[], isWalkFirst?: boolean } = { options: [] }

  // Cards only rerender when something they show changes: the trips, their times to the minute, or how live they are.
  // A newer timetable's runs are new objects, so its itineraries come through though they read the same
  const itineraries = r(
    (): Itinerary[] => {
      if (!from.value || !to.value)
        return []
      const isSameTrip = shown.from === from.value && shown.to === to.value && shown.by === by.value
      const options = plansFor(from.value, to.value, by.value, isSameTrip ? shown.options : [])
      shown = { from: from.value, to: to.value, by: by.value, options, isWalkFirst: isSameTrip ? shown.isWalkFirst : undefined }
      return options
    },
    { isEqual: (a, b) => a.length === b.length && a.every((itinerary, i) => isSameItinerary(itinerary, b[i])) }
  )

  /** The itineraries by the way they go, one card each, its other departures a line under it */
  const ways = r(() => byPattern(itineraries.value))

  /** Whether the ways shown get there by the time asked, which with none asked they do */
  const makesIt = r(() => by.value === undefined || itineraries.value.some(itinerary => itinerary.end <= by.value!))

  /** Minutes and meters to walk the whole way, if worth suggesting, and whether it feels better than the best bus, to go first */
  const walk = r(() => {
    if (!from.value || !to.value)
      return

    const { meters } = walks.value.between(from.value, to.value)
    const seconds = walkSeconds(meters)
    const [best] = itineraries.value
    // Short walks, walks not much longer than the bus, or the only option
    const isWorthIt =
      !best ||
      isWalkOffered(seconds) ||
      seconds <= 1.5 * (best.end - best.start)
    if (!isWorthIt)
      return
    // Leading while it feels better than the best bus, and once leading or not, until that changes by STICKINESS
    const walking = cost(walkingTo(from.value, to.value, by.value), now.value, by.value)
    const isFirst = !best || walking + (shown.isWalkFirst === undefined ? 0 : shown.isWalkFirst ? -STICKINESS : STICKINESS) < cost(best, now.value, by.value)
    shown.isWalkFirst = isFirst
    return { minutes: Math.max(1, Math.round(seconds / 60)), meters, isFirst }
  })

  const itinerary = r((): Itinerary | undefined => {
    if (selected.value === "walk" && from.value && to.value)
      return walkingTo(from.value, to.value, by.value)
    return (
      itineraries.value.find(itinerary => wayKey(itinerary) === selected.value) ??
      itineraries.value[0]
    )
  })

  // The walk from you last measured out, kept while its ends are the same places along the same network, so following
  // along it carries on across replans that only freshen the times
  let measured: { walks: Walks, from: Place, to: Place, line: Line } | undefined
  const lineOf = ({ from, to }: WalkLeg) => {
    if (measured?.from !== from || measured.to !== to || measured.walks !== walks.peek())
      measured = { walks: walks.peek(), from, to, line: toLine(walks.peek().between(from, to).coordinates) }
    return measured.line
  }

  /** The walk an itinerary starts with from where you are, measured out for following along */
  const walkFromYou = (itinerary: Itinerary | undefined) => {
    const leg = itinerary?.legs[0]
    return leg?.kind === "walk" && leg.from.isYou ? lineOf(leg) : undefined
  }

  /** How far along the walk from where you are you've got, since it was last planned */
  const progress = r<Progress>()

  /** Where you are, as a place to plan from, moving only by enough to matter to a plan, or on leaving the walk */
  const you = r<Place>()

  // Each fix follows you along the walk from you. The itinerary is read without depending on it, as you moving replans
  // that walk. Off it for a few fixes in a row, a new way is planned from where you are, and followed afresh
  watch([location], () => {
    const fix = location.value
    if (!fix)
      return
    const line = walkFromYou(itinerary.peek())
    const along = line && walkOn(line, fix, progress.peek())
    const isOff = along !== undefined && isOffPath(along)
    progress.value = isOff ? undefined : along
    const was = you.peek()
    if (!was || isOff || distance(was, fix) >= REPLAN_M)
      you.value = { lat: fix.lat, lon: fix.lon, name: "Your location", isYou: true }
  })

  // A trip from or to you moves with you, except while you're on a bus, which a plan from where you are would have
  // you get off. One from you with no start yet starts where you are as soon as that's known
  watch([you, riding, isFromYou], () => {
    if (isFromYou.value && you.value && (!from.peek() || !riding.peek()))
      from.value = you.value
  })
  watch([you, riding], () => {
    if (to.peek()?.isYou && you.value && !riding.peek())
      to.value = you.value
  })

  /** Each leg of the itinerary as the map draws it, with the walk from you only from where you've got to */
  const legPaths = r((): LegPath[] => {
    const current = itinerary.value
    if (!current)
      return []
    const line = walkFromYou(current)
    const along = progress.value
    return current.legs.map((leg, i) => {
      if (leg.kind === "ride")
        return { coordinates: ridePath(feed.value, leg), via: "network" }
      const walk = walks.value.between(leg.from, leg.to)
      return i === 0 && line
        ? { coordinates: along?.line === line ? sliceLine(line, along.distance, line.length) : line.coordinates, via: walk.via }
        : walk
    })
  })

  const isLocating = r(false)

  /**
   * The current location as a place, or undefined with locationProblem saying why, unless quiet about the page not
   * being allowed it, as a start from you then just shows empty to choose
   */
  const useCurrentLocation = async ({ quiet = false } = {}): Promise<Place | undefined> => {
    locationProblem.value = undefined
    isLocating.value = true
    try {
      const { lat, lon } = await currentLocation()
      return { lat, lon, name: "Your location", isYou: true }
    }
    catch (problem) {
      if (!quiet || permission.peek() !== "denied")
        locationProblem.value = problem as string
    }
    finally {
      isLocating.value = false
    }
  }

  /** The visit the trip was planned for, while it's still to that visit's place, as parking for it asks */
  const visiting = r<Visit>()

  /** The trips saved, each a place and a time of day to be there by */
  const goals = synced<Goal[]>("map-goals", stored => Array.isArray(stored) ? stored.filter(isGoal) : [])
  /** Whether two goals are one: to the same place by the same time */
  const isSameGoal = (a: Goal, b: Goal) =>
    a.name === b.name && a.by === b.by

  /** Whether the trip planned, to somewhere by a time, is saved */
  const isGoalSaved = r(() => to.value !== undefined && by.value !== undefined && goals.value.some(goal => goal.name === to.value!.name && goal.by === hhmm(by.value! * 1000)))

  /** Saves the trip planned, to where by its time of day, once */
  const saveGoal = () => {
    const place = to.peek()
    if (!place || by.peek() === undefined)
      return
    const saved: Goal = { lat: place.lat, lon: place.lon, name: place.name, by: hhmm(by.peek()! * 1000) }
    void goals.edit(goals => [saved, ...goals.filter(goal => !isSameGoal(goal, saved))])
  }

  // By value, as what's stored is read afresh for each edit
  const forgetGoal = (goal: Goal) =>
    void goals.edit(goals => goals.filter(other => !isSameGoal(other, goal)))

  /** Starts the trip from you again, where you were last found until you're found afresh */
  const fromYou = () => {
    from.value = you.peek()
    isFromYou.value = true
  }

  /** The asking for where you are under way for a trip's start, so there's one at a time */
  let locating: Promise<void> | undefined

  /**
   * Where you are, for a trip from you once it has somewhere to go, which is when the browser's asked, never as the
   * page loads
   */
  const locateStart = () => {
    if (!to.peek() || !startsFromYou.peek() || from.peek())
      return locating
    return locating ??= useCurrentLocation({ quiet: true }).then(here => {
      locating = undefined
      // Unless you've picked somewhere while waiting
      if (here && isFromYou.peek() && !from.peek())
        from.value = here
    })
  }

  /** Swaps the trip's ends, a start from you still to be found becoming the destination, found then */
  const swap = async () => {
    const [start, isPending] = [from.peek(), startsFromYou.peek() && !from.peek()]
    isFromYou.value = to.peek()?.isYou === true
    ;[from.value, to.value] = [to.peek(), start]
    if (!isPending)
      return
    const here = await useCurrentLocation({ quiet: true })
    if (here && !to.peek())
      to.value = here
  }

  // A destination chosen for a trip from you, however it's chosen, is when where you are is needed: never as the page
  // loads, whatever it took up, but for a link asking for directions (below)
  watch([to, startsFromYou], () => void locateStart(), { skipFirst: true })

  /** Plans a saved trip again: from where you are, there by its time as it next comes */
  const openGoal = (goal: Goal) => {
    fromYou()
    by.value = nextAt(goal.by, Date.now()) / 1000
    void directTo({ lat: goal.lat, lon: goal.lon, name: goal.name })
  }

  /** Directions to a place, from where you are unless the trip starts somewhere else */
  const directTo = (place: Place) => {
    visiting.value = undefined
    to.value = place
    selected.value = undefined
    return locateStart()
  }

  /** Where a visit (src/shared/visit.mts) is on the map, or nowhere it knows */
  const placeOfVisit = (visit: Visit) =>
    placeOf(gazetteer.peek(), visit.destination.place)

  /**
   * Directions for a visit: to its place, so as to be there by its time less its offset, from where you are, in
   * place of any trip planned; one whose time has come is planned to leave now. Nothing, for a place the map doesn't
   * know
   */
  const planVisit = (visit: Visit) => {
    const place = placeOfVisit(visit)
    if (!place)
      return false
    fromYou()
    by.value = queryOf(visit, now.peek() * 1000).by
    void directTo(place)
    visiting.value = visit
    return true
  }

  /**
   * Every way there by a time, for a visit's reminder to take the best of: the buses that make it, while the time's
   * within the planner's horizon, as stepping through days of no buses is slow and they're planned again nearer
   * the time, and walking
   */
  const waysBy = (from: Place, to: Place, by: number) => [
    ...by - now.peek() <= HORIZON ? planBy(feed.peek(), walks.peek(), runs.peek(), from, to, by, now.peek()) : [],
    walkBy(walks.peek(), from, to, by)
  ]

  /** The way a visit's reminder is set for: the best there by its time from where you are, or none while that's unknown or the time has come */
  const wayToVisit = (visit: Visit) => {
    const place = placeOfVisit(visit)
    const here = you.peek()
    const { by } = queryOf(visit, now.peek() * 1000)
    return place && here && by !== undefined ? bestOf(waysBy(here, place, by), now.peek(), by) : undefined
  }

  // A link from the laundry or dining pages, like /map/?to=laundry/stoke-hall-g05, gives directions from where you are
  // to the building, replacing any trip kept from earlier. The link is then dropped from the URL, so a reload keeps the
  // trip as you've changed it since. Links to anywhere unknown are ignored
  const link = new URLSearchParams(globalThis.location.search).get("to")
  const linked = link === null ? undefined : buildingAt(buildings.peek(), link)
  if (link !== null)
    history.replaceState(history.state, "", globalThis.location.pathname)
  if (linked) {
    fromYou()
    void directTo({ lat: linked.lat, lon: linked.lon, name: linked.name })
  }

  // A trip to elsewhere is no longer for the visit
  watch([to], () => {
    if (visiting.peek() && to.value?.name !== visiting.peek()!.destination.place)
      visiting.value = undefined
  })

  // Start from the current location if the user already allowed it. Otherwise don't keep a trip from or to where you
  // were, as there's no following you from there, and leave its start to choose. Browsers without the permissions API
  // keep it until you next locate yourself
  /** Settled once where you are has been looked for, or found not to be allowed, so a trip from you can be planned */
  const located = (navigator.permissions?.query({ name: "geolocation" }) ?? Promise.reject())
    .then(async status => {
      if (status.state !== "granted") {
        // A start from you kept from before would need asking for, which only a tap may, so it's left to choose
        if (from.peek()?.isYou)
          isFromYou.value = false
        for (const place of [from, to])
          if (place.peek()?.isYou)
            place.value = undefined
      }
      else if (isFromYou.peek() && !from.peek())
        await currentLocation().catch(() => {})
    })
    .catch(() => {})

  return { from, to, by, isFromYou, startsFromYou, fromYou, swap, visiting, selected, itineraries, ways, makesIt, walk, itinerary, progress, legPaths, isLocating, located, linked: linked !== undefined, useCurrentLocation, directTo, planVisit, placeOfVisit, wayToVisit, waysBy, plansFor, walkingTo, goals, isGoalSaved, saveGoal, forgetGoal, openGoal }
}
