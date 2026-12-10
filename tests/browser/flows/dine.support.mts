// What the dining specs answer the pages with, and how they find things on them: every upcoming food to search, its
// servings moved with the menus' days as support/data.mts' `shiftedMenus` moves them, so the first is today; a day's
// meals as the build has them; the build's halls; and the dining page by role, label, and words

import type { BrowserContext, Page } from "@playwright/test"
import { type Meal, type SearchFood, fileUrl } from "../../../src/dining/menus.mts"
import { type Day, addDays, daysBetween, localDay } from "../../../src/shared/time.mts"
import { file, menuDay, menus } from "../support/data.mts"

export { menus }

/** The build's halls, the one shown first where none is remembered first */
export const halls = menus?.halls ?? []

/** How far `shiftedMenus` moves the build's days for `now`, so the first day any hall has a menu for is today */
const shiftOf = (now: number) =>
  menuDay ? daysBetween(menuDay, localDay(now)) : 0

/** Every upcoming food to search, each serving moved as the menus' days are for `now`, and changed by `edit` */
export const shiftedSearch = (now: number, edit = (foods: SearchFood[]) => foods): SearchFood[] =>
  edit((menus ? file<SearchFood[]>(fileUrl(menus.search)) : []).map(food => ({ ...food, servings: food.servings.map(serving => ({ ...serving, day: addDays(serving.day, shiftOf(now)) })) })))

/** Answers the file of every food to search with `shiftedSearch`'s */
export const routeSearch = (target: Page | BrowserContext, now: number, edit?: Parameters<typeof shiftedSearch>[1]) =>
  target.route(`**${fileUrl(menus!.search)}`, route => route.fulfill({ json: shiftedSearch(now, edit) }))

/** A hall's meals on a day of the menus as moved for `now`, as the build has them, or none where it has no menu */
export const mealsOn = (now: number, hall: string, day: Day): Meal[] => {
  const name = menus?.days[hall]?.[addDays(day, -shiftOf(now))]?.file
  return name ? file<Meal[]>(fileUrl(name)) : []
}

/** A food's name in a menu or a search result, which has no role of its own */
const FOOD_NAME = ".food-name"

/** The dining page, by role and label */
export const dining = (page: Page) => {
  const main = page.getByRole("main")
  return {
    main,
    search:  main.getByRole("searchbox", { name: "Search for a food or ingredient" }),
    /** A choice of the page's: "Dining hall", "Day", "Meal" */
    group:   (name: "Dining hall" | "Day" | "Meal") => main.getByRole("group", { name }),
    /** The choice of a group that's pressed */
    chosen:  (name: "Dining hall" | "Day" | "Meal") => main.getByRole("group", { name }).getByRole("button", { pressed: true }),
    /** The diets and allergens, opened by its summary */
    filters: main.getByText("Diets and allergens"),
    /** The names of the foods shown, in order */
    foods:   () => main.locator(FOOD_NAME).allInnerTexts(),
    /** A food in a menu or the results, by its name */
    food:    (name: string) => main.getByRole("listitem").filter({ has: page.locator(FOOD_NAME, { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }),
    /** The lit dot of a hall open now */
    open:    main.getByRole("img", { name: "Open now" }),
    /** The page's last words, which say when the menus are from */
    updated: main.getByText(/were last updated/)
  }
}
