// What's being looked at and searched for: reactive values only, no DOM

import { type Read, r, watch } from "bruh/reactive"
import { resource } from "bruh/time"
import { Meals, MenusIndex, NO_MENUS, fileUrl, type Filters, type Food, type Meal, type SearchFood, type Serving } from "./menus.mts"
import { createSearch } from "./search.mts"
import { menuDays, status } from "./hours.mts"
import { mealFor, mealTime } from "./now.mts"
import { arrayOf, objectOf } from "../shared/json.mts"
import { PATIENCE_MS, latest, missing } from "../shell/build.mts"
import { LOADING, immutable, jsonOf, loadFile } from "../shell/observed.mts"
import { type Day, localDay, localMinutes } from "../shared/time.mts"
import { carried, now as clock, today } from "../shell/lifecycle.mts"
import { toggled } from "../shell/state.mts"
import { synced } from "../shell/sync.mts"

/**
 * The menus' index, swapped for a newer build's as it comes, and none while it can't load (build.mts's `missing`, which
 * the page says), so the page is usable meanwhile: what's chosen is kept as stored, and read against the index as it is
 */
export const index = await latest("menus", MenusIndex, NO_MENUS)

// The index's files, each content-named, so immutable (observed.mts)
const MEALS = loadFile(jsonOf(Meals), () => {})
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

// Most people eat at one hall, so the one last chosen here is remembered
const chosenHall = synced("dining-hall", stored => typeof stored === "string" ? stored : "")

/**
 * The hall a link asks for, as a hall's place on the map links to its own menu: /dining/?hall=<id>, for this visit
 * alone, since plenty of people eat at either as the day goes and following a link isn't choosing a hall
 */
const asked = new URLSearchParams(location.search).get("hall") ?? ""

/** The hall wanted: the one a link asked for, else the one remembered, until another is chosen */
const wantedHall = r(asked || chosenHall.peek())

/** The hall shown: the one wanted where the index has it, else its first */
export const hall = r(() => index.value.halls.find(({ id }) => id === wantedHall.value)?.id ?? index.value.halls[0]?.id ?? "")

/** Shows a hall and remembers it, as choosing one here means */
export const chooseHall = (id: string) => {
  wantedHall.value = id
  void chosenHall.edit(() => id)
}

// The hall chosen on another of your devices is shown here too, but not over one a link asked for
watch([chosenHall], () => {
  if (!asked)
    wantedHall.value = chosenHall.value
})

/** A remembered list, as stored */
const syncedSet = (key: "dining-diets" | "dining-avoid") =>
  synced(key, stored => new Set(Array.isArray(stored) ? stored.filter(item => typeof item === "string") : []), set => [...set])

// Dietary needs don't change from visit to visit
const chosen = {
  diets: syncedSet("dining-diets"),
  avoid: syncedSet("dining-avoid")
}

/** What's chosen of what the index has, so an item no longer there is kept, but asks for nothing */
const knownOf = (set: ReadonlySet<string>, known: readonly string[]) =>
  new Set([...set].filter(item => known.includes(item)))

export const filters = r((): Filters => ({ diets: knownOf(chosen.diets.value, index.value.diets), avoid: knownOf(chosen.avoid.value, index.value.contains) }))

/** Toggles an item of what's chosen as it's stored, so taps in a row each toggle what the one before left */
export const toggleFilter = (kind: keyof Filters, item: string) =>
  void chosen[kind].edit(set => toggled(set, item))

//#endregion

/** Durham's wall clock, to the minute, as of the page's clock */
export const now = r(
  () => ({ day: localDay(clock.value), minute: localMinutes(clock.value) }),
  { isEqual: (a, b) => a.day === b.day && a.minute === b.minute }
)

/** Whether each hall is open now, by hall, where its hours are known now */
export const hallStatus = r(() =>
  Object.fromEntries(Object.entries(index.value.hours).map(([id, hours]) => [id, status(hours, now.value, menuDays(index.value, id))]))
)

/** The day and meal the hall shown serves from now or next (now.mts), which the page follows till others are chosen */
const due = r(() => mealTime(hallStatus.value[hall.value], now.value), { isEqual: (a, b) => a.day === b.day && a.meal === b.meal })

/** A day chosen here, or a search result's, kept while it has a menu */
const chosenDay = r<Day>()

/** The day shown: the one chosen, else the one the hall serves on now or next, where some hall has a menu, else the first that does */
export const day = r(() => {
  const wanted = chosenDay.value ?? due.value.day
  return days.value.includes(wanted) ? wanted : days.value[0] ?? today.value
})

export const chooseDay = (chosen: Day) =>
  chosenDay.value = chosen

/** A meal chosen here, or a search result's, kept from day to day, like breakfast on a day with brunch */
const chosenMeal = r<string>()

/** The meal wanted: the one chosen, else the one the hall serves now or next on its day, else, on another, the first */
export const preferredMeal = r(() => chosenMeal.value ?? (day.value === due.value.day ? due.value.meal : undefined))

export const chooseMeal = (meal: string) =>
  chosenMeal.value = meal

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
/** Whether the day's meals have been loading for longer than a page waits before saying they haven't come */
const isLate = r(false)
let lateness: ReturnType<typeof setTimeout> | undefined
watch([dayFile], () => {
  isLate.value = false
  clearTimeout(lateness)
  lateness = setTimeout(() => isLate.value = true, PATIENCE_MS)
})

/** Whether the menus haven't loaded, the index or the day's meals, as they're tried again, failed or late */
export const hasFailed = r(() =>
  missing.value.includes("menus") || ((mealsLoaded.error.value !== undefined || isLate.value) && dayMeals.value === undefined)
)

/** The meal to show of the day's, the one wanted or the nearest served (now.mts) */
export const menu = r(() => mealFor(dayMeals.value ?? [], preferredMeal.value))

// What's typed is still there after a reload for newer code
const typed = carried("dining-search", () => query.peek())
export const query = r(typeof typed === "string" ? typed : "")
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

/**
 * Shows a meal's menu with a food on it opened, from a search's result, as a step of its own, so Back comes back to
 * the results with what was typed. Following a result isn't choosing a hall, so the one remembered stays
 */
/** A meal's menu shown with a food on it opened, whichever hall serves it, the search put away */
const showFood = (file: string, { hall, day, meal }: Pick<Serving, "hall" | "day" | "meal">) => {
  wantedHall.value = hall
  chooseDay(day)
  chooseMeal(meal)
  focusedFood.value = file
  query.value = ""
}

/**
 * Shows a meal's menu with a food on it opened, from a search's result, as a step of its own, so Back comes back to
 * the results with what was typed, and Forward to the food again. Following a result isn't choosing a hall, so the
 * one remembered stays
 */
export const goToFood = (file: string, { hall, day, meal }: Serving) => {
  history.replaceState({ ...history.state, query: query.peek(), food: undefined }, "")
  history.pushState({ ...history.state, query: "", food: { file, hall, day, meal } }, "")
  showFood(file, { hall, day, meal })
}

// Back or Forward to a step of this page's brings back what was typed in it, or the food it showed
addEventListener("popstate", ({ state }) => {
  const { query: typed, food } = Object(state)
  if (food)
    showFood(food.file, food)
  else {
    focusedFood.value = undefined
    query.value = typeof typed === "string" ? typed : ""
  }
})

export const hallName = (id: string) =>
  index.value.halls.find(hall => hall.id === id)?.name ?? id
