// The trip being planned, from and to where, its itineraries, and you along it: reactive values only, no DOM

import { r, untrack, watch } from "bruh/reactive"
import { ridePath } from "../../transit/shapes.mts"
import { type Progress, type Walk, type Walks, isOffPath, walkOn, walkSeconds } from "../../routing/walks.mts"
import { type Itinerary, type WalkLeg, HORIZON, STICKINESS, TOO_FAR, WALK_FARTHEST, busesOf, cost, firstBus, isSameItinerary, isWalkOffered, plan, planBy, walkBy, walkMinutes, walkOnly, wayKey } from "../../routing/plan.mts"
import { buildRuns } from "../../transit/models/forecast.mts"
import type { Place } from "../../places/search.mts"
import { buildingAt } from "../../places/buildings.mts"
import { placeOf } from "../../social/event.mts"
import { type Visit, queryOf } from "../../shared/visit.mts"
import { bestOf } from "../../reminders/reminder.mts"
import { type Line, sliceLine, toLine } from "../../geo/lines.mts"
import { distance } from "../../geo/projection.mts"
import type { MapData } from "./data.mts"
import { type createLocation, DENIED } from "./location.mts"
import type { createLive } from "./live.mts"
import type { createRiding } from "./riding.mts"
import { isNewVisit, today } from "../../shell/lifecycle.mts"
import { isSameList, store, stored } from "../../shell/state.mts"
import { synced } from "../../shell/sync.mts"
import { byPattern, patternKey } from "./ways.mts"
import { addDays, hhmm, localDay, nextAt } from "../../shared/time.mts"
import { type TripTime, tripTimeOf } from "../link.mts"
import { townOf } from "../../places/durham.mts"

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
const RETAGGED = 120 // s apart a departure of the way chosen may be and still be the bus chosen, as a live bus is tagged anew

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
  const trip: { day?: unknown, from?: unknown, to?: unknown, by?: unknown, at?: unknown, selected?: unknown } = isNewVisit ? {} : Object(stored(TRIP))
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
  /** One time of the two, `by` before `at`, or neither: whichever of them is a number and, if asked, still to come */
  const oneTime = ({ by, at }: { by?: unknown, at?: unknown }, after = -Infinity): TripTime =>
    typeof by === "number" && by > after ? { by } :
    typeof at === "number" && at > after ? { at } : {}
  /**
   * When the trip is for: to be there by a time, or to leave at one, or now, as one value, so choosing one lets go of
   * the other in the same write. One kept that's already past is no time to plan for
   */
  const timing = r<TripTime>(isTripToday ? oneTime(trip, now.peek()) : {})
  const by = r(() => timing.value.by)
  const at = r(() => timing.value.at)

  /** What a way there is chosen for: the trip's ends, a start or destination of you being you wherever you are, and when */
  const ends = r(() =>
    [from.value, to.value].map(place => !place ? "" : place.isYou ? "you" : `${place.lat},${place.lon}`).join(">") + ` ${by.value ?? ""} ${at.value ?? ""}`
  )
  /** The way chosen, by its wayKey or "walk", and what for, which it's no longer chosen once the trip's ends or time change */
  const choice = r(isTripToday && typeof trip.selected === "string" ? { key: trip.selected, ends: ends.peek() } : undefined)
  /** The wayKey of the chosen itinerary, which stays chosen as its times change and as you walk, or "walk" */
  const selected = r(() => choice.value?.ends === ends.value ? choice.value.key : undefined)
  /**
   * The way chosen that could no longer be caught, and the next departure of that way chosen in its place, if any, to
   * be said rather than drawn over unsaid, until another way is chosen or the trip changes
   */
  const lost = r<{ was?: Itinerary, next?: Itinerary }>()
  watch([ends], () => lost.value = undefined, { skipFirst: true })

  /** Chooses a way there by its wayKey, or walking, or none for the best */
  const choose = (key: string | undefined) => {
    lost.value = undefined
    choice.value = key === undefined ? undefined : { key, ends: ends.peek() }
  }

  watch(() => {
    store(TRIP, { day: today.peek(), from: from.value, to: to.value, ...timing.value, selected: selected.value })
  })

  /** The timetable's runs about a day after tomorrow, which the day's runs don't reach, as they were last made */
  let timetabled: { feed: unknown, day: string, runs: ReturnType<typeof buildRuns> } | undefined
  /**
   * The runs to plan with about a time: the day's, as forecast, through tomorrow, and further ahead, the timetable's
   * for that day
   */
  const runsAbout = (time: number) => {
    const day = localDay(time * 1000)
    if (day <= addDays(today.value, 1))
      return runs.value
    if (timetabled?.feed !== feed.value || timetabled.day !== day)
      timetabled = { feed: feed.value, day, runs: buildRuns(feed.value, day) }
    return timetabled.runs
  }

  /**
   * The ways there by bus from a place to another: the best leaving now, or at the time to leave at; or with a time to
   * get there by, the best that make it, else, as none does, the best leaving from HORIZON before it, or now. Those
   * `shown` last time keep their place while they hold up, and the one `chosen` while it can be caught
   */
  const plansFor = (from: Place, to: Place, { by, at }: TripTime, shown: Itinerary[] = [], chosen?: Itinerary): Itinerary[] => {
    const start = Math.max(now.value, by === undefined ? at ?? 0 : by - HORIZON)
    const days = runsAbout(by ?? start)
    const inTime = by === undefined ? [] : planBy(feed.value, walks.value, days, from, to, by, now.value, shown, chosen)
    return inTime.length ? inTime : plan(feed.value, walks.value, days, from, to, start, shown, chosen)
  }

  /**
   * Walking the whole way, leaving now or at the time to leave at, or with a time to get there by, so as to be there
   * then, its allowance left
   */
  const walkingTo = (from: Place, to: Place, { by, at }: TripTime) =>
    by === undefined ? walkOnly(walks.value, from, to, Math.max(now.peek(), at ?? 0)) : walkBy(walks.value, from, to, by)

  /** When the trip leaves at the soonest: now, or the time to leave at */
  const leaving = r(() => Math.max(now.value, at.value ?? 0))

  /** The options last planned, and for which trip, which stay shown while they hold up as the forecast shifts, and whether the walk led them */
  let shown: { from?: Place, to?: Place, by?: number, at?: number, options: Itinerary[], isWalkFirst?: boolean } = { options: [] }
  /** The itinerary of the way chosen as last planned, planned again with each replan until it can't be caught */
  let held: Itinerary | undefined

  // Cards only rerender when something they show changes: the trips, their times to the minute, or how live they are.
  // A newer timetable's runs are new objects, so its itineraries come through though they read the same
  const itineraries = r(
    (): Itinerary[] => {
      if (!from.value || !to.value)
        return []
      const isSameTrip = shown.from === from.value && shown.to === to.value && shown.by === by.value && shown.at === at.value
      const chosen = selected.value !== undefined && held && wayKey(held) === selected.value ? held : undefined
      const options = plansFor(from.value, to.value, timing.value, isSameTrip ? shown.options : [], chosen)
      shown = { from: from.value, to: to.value, by: by.value, at: at.value, options, isWalkFirst: isSameTrip ? shown.isWalkFirst : undefined }
      return options
    },
    { isEqual: (a, b) => isSameList(a, b, isSameItinerary) }
  )

  /** The itineraries by the way they go, one card each, its other departures a line under it */
  const ways = r(() => byPattern(itineraries.value))

  /** Whether the ways shown get there by the time asked, which with none asked they do */
  const makesIt = r(() => by.value === undefined || itineraries.value.some(itinerary => itinerary.end <= by.value!))

  /**
   * Minutes and meters to walk the whole way, if worth suggesting, whether it feels better than the best bus, to go
   * first, and whether it's too far to be a way there in itself. Never past WALK_FARTHEST
   */
  const walk = r(() => {
    if (!from.value || !to.value)
      return

    const { meters } = walks.value.between(from.value, to.value)
    const seconds = walkSeconds(meters)
    const [best] = itineraries.value
    // Short walks, walks not much longer than the bus, or the only option, short of a day's walk
    const isWorthIt =
      seconds <= WALK_FARTHEST &&
      (!best || isWalkOffered(seconds) || seconds <= 1.5 * (best.end - best.start))
    if (!isWorthIt)
      return
    // Leading while it feels better than the best bus, and once leading or not, until that changes by STICKINESS
    const walking = cost(walkingTo(from.value, to.value, timing.value), leaving.value, by.value)
    const isFirst = !best || walking + (shown.isWalkFirst === undefined ? 0 : shown.isWalkFirst ? -STICKINESS : STICKINESS) < cost(best, leaving.value, by.value)
    shown.isWalkFirst = isFirst
    return { minutes: walkMinutes(meters), meters, isFirst, isTooFar: seconds > TOO_FAR }
  })

  /** The itinerary of the way chosen, once you're on a bus, which is caught, though no longer planned to be */
  const ridden = (key: string) =>
    riding.value !== undefined && held && wayKey(held) === key ? held : undefined

  /**
   * The itinerary drawn: the way chosen, kept as it's ridden, and with none, walking where it leads and isn't too far,
   * else the best bus. Nothing while the way chosen is being found again, so another is never drawn in its place
   */
  const itinerary = r((): Itinerary | undefined => {
    if (!from.value || !to.value)
      return
    const key = selected.value
    const isWalking = key === "walk" || key === undefined && walk.value?.isFirst === true && !walk.value.isTooFar
    if (isWalking)
      return walkingTo(from.value, to.value, timing.value)
    return key === undefined ? itineraries.value[0] : itineraries.value.find(itinerary => wayKey(itinerary) === key) ?? ridden(key)
  })

  /**
   * Where the way chosen is gone from the ways planned, the same bus as it's planned anew, or once its run is gone, as
   * a live bus tagged anew, the way's departure at about its time
   */
  const refind = (was: Itinerary, options: Itinerary[]) => {
    const isRunGone = was.legs.some(leg => leg.kind === "ride" && !runs.peek().some(run => run.trip.id === leg.run.trip.id && run.base === leg.run.base))
    return (
      options.find(option => busesOf(option) === busesOf(was)) ??
      (isRunGone ? options.find(option => patternKey(option) === patternKey(was) && Math.abs(option.start - was.start) <= RETAGGED) : undefined)
    )
  }

  // The way chosen stays chosen as it's planned anew: by its wayKey, else as the same bus, tagged anew or caught at
  // another stop. Once it can't be caught, the way's next departure is chosen in its place, or with none, nothing is,
  // and either is said. On a bus, it's the one being ridden
  watch([itineraries, selected], () => {
    const key = selected.value
    const options = itineraries.value
    if (key === undefined || key === "walk" || !from.peek() || !to.peek() || untrack(() => ridden(key)))
      return
    const exact = options.find(option => wayKey(option) === key)
    const was = held && wayKey(held) === key ? held : undefined
    const found = exact ?? (was && refind(was, options))
    if (found) {
      held = found
      if (!exact)
        choice.value = { key: wayKey(found), ends: ends.peek() }
      return
    }
    const next = was && options
      .filter(option => patternKey(option) === patternKey(was) && option.start > was.start)
      .sort((a, b) => a.start - b.start)[0]
    held = next
    choice.value = next && { key: wayKey(next), ends: ends.peek() }
    lost.value = { was, next }
  })

  /**
   * The first bus there from when the trip's planned from, however far ahead, and whether it's in the hours planned
   * for, for where no way by bus is listed: read only then, as it scans the runs through tomorrow
   */
  const nextBus = r(() => {
    const start = Math.max(leaving.value, by.value === undefined ? 0 : by.value - HORIZON)
    const first = from.value && to.value ? firstBus(feed.value, walks.value, runsAbout(start), from.value, to.value, start) : undefined
    return first && { first, isSoon: first.start - start <= HORIZON }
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

  /** Leaves now, with no time to leave at or be there by */
  const leaveNow = () =>
    void (timing.value = {})

  /** Gets there by a time, in epoch seconds, leaving when that takes, or with none, leaves now */
  const arriveBy = (by: number | undefined) =>
    void (timing.value = oneTime({ by }))

  /** Leaves at a time, in epoch seconds, getting there soonest from then */
  const leaveAt = (at: number) =>
    void (timing.value = { at })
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

  /**
   * Directions to a place, in place of any trip planned, its start and its time too: from where you are, leaving now,
   * unless a start or a time is given
   */
  const directTo = (place: Place, when: TripTime = {}, start?: Place) => {
    if (!start || start.isYou)
      fromYou()
    else
      from.value = start
    timing.value = oneTime(when)
    visiting.value = undefined
    to.value = place
    choose(undefined)
    return locateStart()
  }

  /** Plans a saved trip again: from where you are, there by its time as it next comes */
  const openGoal = ({ lat, lon, name, by }: Goal) =>
    void directTo({ lat, lon, name }, { by: nextAt(by, Date.now()) / 1000 })

  /** Where a visit (src/shared/visit.mts) is on the map, or nowhere it knows */
  const placeOfVisit = (visit: Visit) =>
    placeOf(gazetteer.peek(), visit.destination.place)

  /**
   * Directions from where you are, in place of any trip planned: to a place, leaving now, or for a visit, to its place
   * so as to be there by its time less its offset, one whose time has come leaving now. Nothing, for a visit to a
   * place the map doesn't know
   */
  const planTo = (target: Place | Visit) => {
    if (!("destination" in target)) {
      void directTo(target)
      return true
    }
    const place = placeOfVisit(target)
    if (!place)
      return false
    void directTo(place, { by: queryOf(target, now.peek() * 1000).by })
    visiting.value = target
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

  /**
   * The way a visit's reminder is set for: the best there by its time from where you are, or none while that's unknown
   * or the time has come. Where you are is read where it's tracked, so a reminder offered before it was known is
   * planned again once it is
   */
  const wayToVisit = (visit: Visit) => {
    const place = placeOfVisit(visit)
    const here = you.value
    const { by } = queryOf(visit, now.peek() * 1000)
    return place && here && by !== undefined ? bestOf(waysBy(here, place, by), now.peek(), by) : undefined
  }

  /**
   * The place a link's `to` names: a dining hall's or laundry building's id, a place the map knows by name, whatever
   * its case, a stop by name, or a spot as "lat,lon", a pin dropped there
   */
  const placeLinked = (link: string): Place | undefined => {
    const building = buildingAt(buildings.peek(), link)
    if (building)
      return { lat: building.lat, lon: building.lon, name: building.name }
    const name = link.trim().toLowerCase()
    const named = gazetteer.peek().find(place => place.name.toLowerCase() === name)
    if (named)
      return placeOf(gazetteer.peek(), named.name)
    const other = [...buildings.peek(), ...feed.peek().stops].find(place => place.name.toLowerCase() === name)
    if (other)
      return { lat: other.lat, lon: other.lon, name: other.name }
    const town = townOf(link)
    if (town)
      return town
    const [lat, lon] = link.split(",").map(Number)
    if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(link) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
      return { lat, lon, name: "Dropped pin" }
  }

  /** How a link names a place: by its name, where that names it back, else where it is */
  const linkOf = (place: Place) => {
    const named = placeLinked(place.name)
    return named && distance(named, place) < 1 ? place.name : `${+place.lat.toFixed(5)},${+place.lon.toFixed(5)}`
  }

  /** The trip as a link to its directions: where to, and when, from wherever it's opened */
  const tripPage = r(() =>
    to.value && !to.value.isYou ? { kind: "directions" as const, to: linkOf(to.value), ...timing.value } : undefined
  )

  // A link from the laundry or dining pages, like /map/?to=laundry/stoke-hall-g05, or a trip shared, like
  // /map/directions?to=Kingsbury+Hall&by=2026-12-09T09:00, gives directions from where you are there, by the time
  // asked, replacing any trip kept from earlier. The link is then dropped from the URL, so a reload keeps the trip as
  // you've changed it since. Links to anywhere unknown are ignored
  const query = new URLSearchParams(globalThis.location.search)
  const link = query.get("to")
  const linked = link === null ? undefined : placeLinked(link)
  if (link !== null)
    history.replaceState(history.state, "", globalThis.location.pathname)
  if (linked)
    void directTo(linked, oneTime(tripTimeOf(query), now.peek()))

  // A trip to elsewhere is no longer for the visit
  watch([to], () => {
    if (visiting.peek() && to.value?.name !== visiting.peek()!.destination.place)
      visiting.value = undefined
  })

  // A trip from you where you've refused the page your location starts empty, and says why, once there's somewhere to
  // go; a start chosen, or allowing it, takes the sentence away
  watch([permission, isFromYou, from, to], () => {
    const isRefused = permission.value === "denied" && isFromYou.value && !from.value && to.value !== undefined
    if (isRefused)
      locationProblem.value = DENIED
    else if (locationProblem.peek() === DENIED)
      locationProblem.value = undefined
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

  return { from, to, by, at, leaving, leaveNow, arriveBy, leaveAt, isFromYou, startsFromYou, fromYou, swap, visiting, selected, choose, lost, nextBus, tripPage, itineraries, ways, makesIt, walk, itinerary, progress, legPaths, isLocating, located, linked: linked !== undefined, useCurrentLocation, directTo, planTo, placeOfVisit, wayToVisit, waysBy, plansFor, walkingTo, goals, isGoalSaved, saveGoal, forgetGoal, openGoal }
}
