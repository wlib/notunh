// What the campus is doing now, for the sheet's Campus view and the pages it leads to (ui/Campus.tsx): each dining
// hall's standing and the meal it's serving, read from today's menu file once something shows it, and what dining as
// a whole is doing (src/dining/now.mts), which Today, Campus and the search all say, and every laundry
// room's counts as the Worker's collector last saw them, asked for only while something shows them. The
// laundry rooms you've starred are the laundry page's own, remembered under the same key, so either side follows the
// other. Reactive values only, no DOM

import { getScope, r, runIn, type Read } from "bruh/reactive"
import { type Observed, poll, resource } from "bruh/time"
import { type Status, status } from "../../dining/hours.mts"
import { type Hall, type Meal, fileUrl } from "../../dining/menus.mts"
import { diningNow, mealHour } from "../../dining/now.mts"
import type { RoomSummary, Summaries } from "../../laundry/infer.mts"
import { ROOMS, STARRED, readStarred } from "../../laundry/rooms.mts"
import type { Room } from "../../laundry/upstream.mts"
import type { Building } from "../../places/buildings.mts"
import { arrayOf, getJson } from "../../shared/json.mts"
import { slug } from "../../shared/slug.mts"
import { localDay, localMinutes } from "../../shared/time.mts"
import { LIVE, LOADING, jsonOf, loadFile, reported } from "../../shell/observed.mts"
import { isVisible } from "../../shell/lifecycle.mts"
import { toggled } from "../../shell/state.mts"
import { synced } from "../../shell/sync.mts"
import type { MapData } from "./data.mts"

// The collector's counts are cached for 5 minutes, so asking sooner would only hear the same answer
const COUNTS_POLL_MS = 5 * 60_000

const MEALS = loadFile(jsonOf(arrayOf<Meal>()), () => {})

/** What a live source last answered, and when it was received, if ever, and whether the last ask of it failed */
export type Live<T> = { value?: T, received?: number, isFailing: boolean }

/** The meal a clock hour is for, as the dining page opens on it (src/dining/state.mts) */
export const mealAt = (hour: number) =>
  hour < 10 ? "breakfast" : hour < 15 ? "lunch" : "dinner"

/**
 * A hall now: whether it's open and till when, and the meal it's serving, or serves as it opens later today, once
 * today's menu has loaded
 */
export type HallNow = Hall & { standing?: Status, meal?: Meal }

/** A laundry room with the building it's in, which the map marks */
export type Laundry = { room: Room, building?: Building }

export const createCampus = ({ menus, buildings, now }: Pick<MapData, "menus" | "buildings"> & { now: Read<number> }) => {
  const scope = getScope()
  /** Whether anything shows the halls' meals or the rooms' counts yet, so a visit that never looks costs nothing */
  const wantsMeals = r(false)
  const wantsCounts = r(false)

  /** Durham's clock to the minute, so what follows it is made again no oftener */
  const minute = r(() => Math.floor(now.value / 60))
  const day = r(() => localDay(minute.value * 60_000))

  /**
   * Each hall's meals today, as a resource of its own (bruh/time) of today's menu file, loaded however many tries it
   * takes once anything shows the halls' meals, each as it loads, the day before's kept until today's has
   */
  const loads = new Map<string, Observed<Meal[] | undefined>>()
  const servedAt = (id: string) => {
    let found = loads.get(id)
    if (!found)
      loads.set(id, found = runIn(scope, () => resource(r(() => {
        const file = wantsMeals.value ? menus.value.days[id]?.[day.value]?.file : undefined
        return file && fileUrl(file)
      }), async (url, signal) => url ? MEALS(url, signal) : undefined, LOADING)))
    return found.last.value?.value
  }

  /** Durham's wall clock at the minute */
  const wall = r(() => ({ day: day.value, minute: localMinutes(minute.value * 60_000) }))

  /** Each hall now, once asked for */
  const halls = r((): HallNow[] =>
    menus.value.halls.map(hall => {
      const hours = menus.value.hours[hall.id]
      const meals = servedAt(hall.id) ?? []
      const standing = hours && status(hours, wall.value)
      const wanted = mealAt(mealHour(standing, wall.value))
      return {
        ...hall,
        standing,
        meal: meals.find(({ meal }) => meal === wanted) ?? meals.find(({ meal }) => meal === "brunch") ?? meals.at(-1)
      }
    })
  )

  /** What dining is doing now, as one shape for everything that says so */
  const dining = r(() => diningNow(halls.value, wall.value))

  /** Every laundry room's counts, as last answered while something shows them and the page is in view, and how asking is going */
  const polled = poll(r(), reported((_, signal) => getJson<Summaries>("/api/laundry/rooms", { signal })), {
    active: r(() => wantsCounts.value && isVisible.value),
    every:  COUNTS_POLL_MS,
    ...LIVE
  })
  const counted = r((): Live<Summaries> => ({ value: polled.last.value?.value, received: polled.last.value?.received, isFailing: polled.error.value !== undefined }))

  /** The rooms starred, as the laundry page stars them */
  const starred = synced(STARRED, readStarred, set => [...set])

  /** Every laundry room with its building, those starred first */
  const laundry = r((): Laundry[] =>
    ROOMS
      .map(room => ({ room, building: buildings.value.find(building => building.rooms?.includes(slug(room.name))) }))
      .sort((a, b) => +starred.value.has(b.room.id) - +starred.value.has(a.room.id))
  )

  return {
    /** Asks for today's menus, as something shows the halls' meals */
    wantMeals: () => wantsMeals.value = true,
    /** Starts asking for the rooms' counts, as something shows them */
    wantCounts: () => wantsCounts.value = true,
    hallsNow: halls,
    dining,
    laundryCounts: counted,
    /** A room's counts, where they've been heard */
    countsOf: (id: string): RoomSummary | undefined => counted.value.value?.rooms[id],
    laundry,
    starredRooms: starred,
    toggleStarred: (id: string) => void starred.edit(set => toggled(set, id))
  }
}
