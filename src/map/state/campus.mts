// What the campus is doing now, for the sheet's Campus view and the pages it leads to (ui/Campus.tsx): each dining
// hall's standing and the meal it's serving, read from today's menu file once something shows it, and what dining as
// a whole is doing (src/dining/now.mts), which Today, Campus and the search all say, and every laundry
// room's counts as the Worker's collector last saw them, asked for only while something shows them. The
// laundry rooms you've starred are the laundry page's own, remembered under the same key, so either side follows the
// other. Reactive values only, no DOM

import { getScope, r, runIn, type Read } from "bruh/reactive"
import { type Observed, poll, resource } from "bruh/time"
import { type Status, menuDays, status } from "../../dining/hours.mts"
import { type Hall, type Meal, Meals, fileUrl } from "../../dining/menus.mts"
import { diningNow, mealFor, mealTime } from "../../dining/now.mts"
import { COUNTS_POLL, askCounts } from "../../laundry/counts.mts"
import type { RoomSummary, Summaries } from "../../laundry/infer.mts"
import { ROOMS, STARRED, readStarred } from "../../laundry/rooms.mts"
import type { Room } from "../../laundry/upstream.mts"
import type { Building } from "../../places/buildings.mts"
import { slug } from "../../shared/slug.mts"
import { localDay, localMinutes } from "../../shared/time.mts"
import { LOADING, jsonOf, loadFile } from "../../shell/observed.mts"
import { isVisible } from "../../shell/lifecycle.mts"
import { toggled } from "../../shell/state.mts"
import { synced } from "../../shell/sync.mts"
import type { MapData } from "./data.mts"

const MEALS = loadFile(jsonOf(Meals), () => {})

/** What a live source last answered, and when it was received, if ever, and whether the last ask of it failed */
export type Live<T> = { value?: T, received?: number, isFailing: boolean }

/**
 * A hall now: whether it's open and till when, where its hours now are known, and the meal it's serving, or serves as
 * it next opens, once that day's menu has loaded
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

  /** Durham's wall clock at the minute */
  const wall = r(() => ({ day: day.value, minute: localMinutes(minute.value * 60_000) }))

  /** Each hall's standing, where its hours now are known, and the day and meal it serves from now or next */
  const standings = r(() =>
    Object.fromEntries(menus.value.halls.map(({ id }) => {
      const hours = menus.value.hours[id]
      const standing = hours && status(hours, wall.value, menuDays(menus.value, id))
      return [id, { standing, due: mealTime(standing, wall.value) }]
    }))
  )

  /**
   * Each hall's meals on the day it serves from now or next, as a resource of its own (bruh/time) of that day's menu
   * file, loaded however many tries it takes once anything shows the halls' meals, each as it loads, the day before's
   * kept until the next's has
   */
  const loads = new Map<string, Observed<Meal[] | undefined>>()
  const servedAt = (id: string) => {
    let found = loads.get(id)
    if (!found)
      loads.set(id, found = runIn(scope, () => resource(r(() => {
        const file = wantsMeals.value ? menus.value.days[id]?.[standings.value[id].due.day]?.file : undefined
        return file && fileUrl(file)
      }), async (url, signal) => url ? MEALS(url, signal) : undefined, LOADING)))
    return found.last.value?.value
  }

  /** Each hall now, once asked for */
  const halls = r((): HallNow[] =>
    menus.value.halls.map(hall => {
      const { standing, due } = standings.value[hall.id]
      return { ...hall, standing, meal: mealFor(servedAt(hall.id) ?? [], due.meal) }
    })
  )

  /** What dining is doing now, as one shape for everything that says so */
  const dining = r(() => diningNow(halls.value, wall.value))

  /** Every laundry room's counts, as last answered while something shows them and the page is in view, and how asking is going */
  const polled = poll(r(), askCounts, { active: r(() => wantsCounts.value && isVisible.value), ...COUNTS_POLL })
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
