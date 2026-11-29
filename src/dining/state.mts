// What's being looked at and searched for: reactive values only, no DOM

import { type Read, r, watch } from "bruh/reactive"
import { resource } from "bruh/time"
import { MenusIndex, fileUrl, type Filters, type Food, type Meal, type SearchFood, type Serving } from "./menus.mts"
import { createSearch } from "./search.mts"
import { status } from "./hours.mts"
import { arrayOf, objectOf } from "../shared/json.mts"
import { latest } from "../shell/build.mts"
import { LOADING, immutable, jsonOf, loadFile } from "../shell/observed.mts"
import { localDay, localHour, localMinutes } from "../shared/time.mts"
import { now as clock, today } from "../shell/lifecycle.mts"
import { toggled } from "../shell/state.mts"
import { synced } from "../shell/sync.mts"

/** The menus' index, swapped for a newer build's as it comes */
export const index = await latest("menus", MenusIndex)

// The index's files, each content-named, so immutable (observed.mts)
const MEALS = loadFile(jsonOf(arrayOf<Meal>()), () => {})
const FOOD = jsonOf(objectOf<Food>())
const FOODS = loadFile(jsonOf(arrayOf<SearchFood>()), () => {})

/** A food's ingredients, nutrition, and the rest, by its file, loaded once read, until the scope it's made in ends */
export const foodOf = (file: string) =>
  immutable(r(fileUrl(file)), FOOD, () => {})

/** Every day with a menu from today on, recomputed when the index changes */
export const days = r(() =>
  [...new Set(Object.values(index.value.days).flatMap(Object.keys))].filter(day => day >= today.peek()).sort()
)

//#region Remembered between visits

const hallOr = (id: unknown, otherwise: string) =>
  index.peek().halls.find(hall => hall.id === id)?.id ?? otherwise

// Most people eat at one hall, so the one last chosen here is remembered
const chosenHall = synced("dining-hall", stored => hallOr(stored, index.peek().halls[0]?.id ?? ""))

/**
 * The hall a link asks for, as a hall's place on the map links to its own menu: /dining/?hall=<id>, for this visit
 * alone, since plenty of people eat at either as the day goes and following a link isn't choosing a hall
 */
const asked = hallOr(new URLSearchParams(location.search).get("hall"), "")

/** The hall shown: the one a link asked for, else the one remembered, until another is chosen */
export const hall = r(asked || chosenHall.peek())

/** Shows a hall and remembers it, as choosing one here means */
export const chooseHall = (id: string) => {
  hall.value = id
  void chosenHall.edit(() => id)
}

// The hall chosen on another of your devices is shown here too, but not over one a link asked for
watch([chosenHall], () => {
  if (!asked)
    hall.value = chosenHall.value
})

/** A remembered list, keeping only items that still exist */
const syncedSet = (key: "dining-diets" | "dining-avoid", known: readonly string[]) =>
  synced(key, stored => new Set(Array.isArray(stored) ? stored.filter(item => known.includes(item)) : []), set => [...set])

// Dietary needs don't change from visit to visit
const chosen = {
  diets: syncedSet("dining-diets", index.peek().diets),
  avoid: syncedSet("dining-avoid", index.peek().contains)
}
export const filters = r((): Filters => ({ diets: chosen.diets.value, avoid: chosen.avoid.value }))

/** Toggles an item of what's chosen as it's stored, so taps in a row each toggle what the one before left */
export const toggleFilter = (kind: keyof Filters, item: string) =>
  void chosen[kind].edit(set => toggled(set, item))

//#endregion

export const day = r(days.peek()[0] ?? today.peek())
// A day a newer index no longer has gives way to its first
watch([days], () => {
  if (!days.value.includes(day.peek()))
    day.value = days.value[0] ?? today.peek()
})

const hour = localHour(clock.peek())

// The meal wanted, kept when it isn't served on a day, like breakfast on a day with brunch
export const preferredMeal = r(
  day.peek() !== today.peek()  ? "breakfast" :
  hour < 10                    ? "breakfast" :
  hour < 15                    ? "lunch" :
                                 "dinner"
)

/** The meals the hall serves that day */
export const meals = r(() => index.value.days[hall.value]?.[day.value]?.meals ?? [])

/** The file with the hall's meals that day, if it has a menu, changing only for another menu, not a newer index */
const dayFile = r(() => index.value.days[hall.value]?.[day.value]?.file)

/** The day's file of meals, loaded once read, each one wanted in place of the one before */
const mealsLoaded = resource(dayFile, async (file, signal) => ({ file, meals: file ? await MEALS(fileUrl(file), signal) : [] }), LOADING)

/** The hall's meals that day, undefined while they load, and empty when there's no menu */
export const dayMeals = r((): Meal[] | undefined => {
  const file = dayFile.value
  const loaded = file ? mealsLoaded.last.value?.value : undefined
  return !file ? [] : loaded?.file === file ? loaded.meals : undefined
})
/** Whether the day's meals have failed to load, as they're tried again */
export const hasFailed = r(() => mealsLoaded.error.value !== undefined && dayMeals.value === undefined)

/** The meal to show, with brunch standing in for breakfast or lunch */
export const menu = r((): Meal | undefined => {
  const served = dayMeals.value ?? []
  return (
    served.find(({ meal }) => meal === preferredMeal.value) ??
    served.find(({ meal }) => meal === "brunch" && ["breakfast", "lunch"].includes(preferredMeal.value)) ??
    served[0]
  )
})

export const query = r("")
export const isSearching = r(() => query.value.trim().length >= 2)

/** Every upcoming food and a search over them, loaded once a search first reads them, and again for a newer index's */
const foodsLoaded = resource(r(() => index.value.search), async (file, signal) => {
  const foods = await FOODS(fileUrl(file), signal)
  return { file, foods, search: createSearch(foods) }
}, LOADING)
export const searchable = r(() => foodsLoaded.last.value?.value)
/** Whether the foods to search have failed to load, as they're tried again */
export const searchFailed = r(() => foodsLoaded.error.value !== undefined && foodsLoaded.last.value === undefined)

/** A food, by its file, to open and scroll to once its menu shows, from following a search result there */
export const focusedFood = r<string>()

/** Shows a meal's menu with a food on it opened */
export const goToFood = (file: string, { hall: servedAt, day: servedOn, meal }: Serving) => {
  chooseHall(servedAt)
  day.value = servedOn
  preferredMeal.value = meal
  focusedFood.value = file
  query.value = ""
}

/** Durham's wall clock, to the minute, as of the page's clock */
export const now = r(
  () => ({ day: localDay(clock.value), minute: localMinutes(clock.value) }),
  { isEqual: (a, b) => a.day === b.day && a.minute === b.minute }
)

/** Whether each hall is open now, by hall, for halls with hours */
export const hallStatus = r(() =>
  Object.fromEntries(Object.entries(index.value.hours).map(([id, hours]) => [id, status(hours, now.value)]))
)

export const hallName = (id: string) =>
  index.value.halls.find(hall => hall.id === id)?.name ?? id
