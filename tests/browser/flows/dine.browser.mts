// Dining, on a phone, from the build's menus moved by whole days so their first is today (support/data.mts'
// `shiftedMenus`), with the foods to search moved with them (dine.support.mts), on a clock set to this week's Tuesday
// wherever the hour matters: what a hall's standing and its menu say on a day without one, after the night's close,
// and when the menus are old; a search's results and following one; the filters; a menu that fails, online and
// offline; and the map's words for the same halls. The known bugs are tests of what's right, marked as failing

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { type HasMenu, spansOn, wallDate } from "../../../src/dining/hours.mts"
import { fileUrl, passes } from "../../../src/dining/menus.mts"
import { urlOf } from "../../../src/map/link.mts"
import { DAY, type Day, addDays, atClock, daysBetween, localDay } from "../../../src/shared/time.mts"
import { sheet } from "../support/app.mts"
import { expect, keptThings, phone, setOffline, skewClock, test } from "../support/contexts.mts"
import { routeMenus, shiftedMenus } from "../support/data.mts"
import { thisWeek } from "./crs.support.mts"
import { dining, halls, mealsOn, menus, routeSearch, shiftedSearch } from "./dine.support.mts"
import { cacheSettled, controlled, isMarked, mark } from "./sw.support.mts"

// A route answers only where no service worker does
test.use({ ...phone, serviceWorkers: "block" })
test.skip(!menus || halls.length < 2, "the build has no menus of two halls")

/** This week's Tuesday at a time of day, a weekday both halls usually open */
const tuesday = (time: string) =>
  thisWeek(Date.now(), 1, time)

const [home, other] = halls

/**
 * A moment as long before `now` as the build's menus run, and two days more, so menus moved to it end before today
 */
const beforeMenus = (now: number) => {
  const days = Object.values(menus?.days ?? {}).flatMap(byDay => Object.keys(byDay)).sort()
  return now - (daysBetween(days[0], days.at(-1)!) + 2) * DAY
}

/** The menus moved so their first day is today, which have one each day the tests here look at */
const EVERY_DAY: HasMenu = () => true

/** A wall clock's minute of a day as the pages say it, "7:15 AM", whatever space the engine puts before its AM or PM */
const clockOf = (day: Day, minute: number) =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(wallDate({ day, minute })).replace(/\s/g, "\\s")

/** A day as a date says it, "Dec 7" */
const dateOf = (at: number) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }).format(at)

/** A hall's row on the map's Dining page, by its name */
const hallRow = (page: Page, name: string) =>
  sheet(page).panel.getByRole("listitem").filter({ hasText: name })

/** The first station of the meal shown, which is there once a menu is */
const station = (page: Page) =>
  dining(page).main.getByRole("heading", { level: 2 }).first()

test.describe("a day without a menu", () => {
  test.beforeEach(async ({ page }) => {
    const now = tuesday("12:00")
    await page.clock.setFixedTime(now)
    // The menus end two days before today, however many days the build's have
    await routeMenus(page, beforeMenus(now))
  })

  test("[DINE-01] the dining page says no menu is posted and doesn't call a hall open on its usual hours", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/dining/")
    const { main, open: lit } = dining(page)
    await expect(main).toContainText(/no menu|hasn't posted a menu/i)
    await expect(lit).toHaveCount(0)
    await expect(main).not.toContainText(/Open (till|until)/)
  })

  test("[DINE-01] the map's Dining page doesn't call a hall open on its usual hours", async ({ page, fixture }) => {
    await open(page, fixture.origin, urlOf({ kind: "dining" }))
    await expect(sheet(page).heading).toHaveText("Dining")
    await expect(hallRow(page, home.name)).toBeVisible()
    await expect(hallRow(page, home.name)).not.toContainText(/Open (till|until)/)
  })
})

test("[DINE-02] after the halls have closed for the night, dining opens on tomorrow's breakfast", async ({ page, fixture }) => {
  const now = tuesday("23:30")
  test.skip(!shiftedMenus(now)?.days[home.id]?.[addDays(localDay(now), 1)]?.meals.includes("breakfast"), "the build's first hall has no breakfast on its menus' second day")
  await page.clock.setFixedTime(now)
  await routeMenus(page, now)
  await open(page, fixture.origin, "/dining/")
  const { main, chosen } = dining(page)
  await expect(chosen("Dining hall")).toContainText(home.name)
  await expect(main).toContainText(/Closed · opens tomorrow/)
  await expect(station(page)).toBeVisible()
  await expect(chosen("Day")).toContainText("Tomorrow")
  await expect(chosen("Meal")).toHaveText("Breakfast")
})

const expectRememberedHall = async (page: Page, origin: string) => {
  const { chosen, filters, main } = dining(page)
  await expect(chosen("Dining hall")).toContainText(other.name)
  // A choice made after it, so whatever showing the other hall kept is kept by the time this is
  await filters.click()
  await main.getByRole("button", { name: menus!.diets[0], exact: true }).click()
  await expect.poll(async () => Object.keys((await keptThings(page))?.entries ?? {})).toContain("dining-diets")
  await open(page, origin, "/dining/")
  await expect(filters).toContainText("1 on")
  await expect(chosen("Dining hall")).toContainText(home.name)
}

test.describe("a search's results", () => {
  test("[DINE-04] Back after following a result to its menu comes back to the results, with what was typed", async ({ page, fixture }) => {
    const now = Date.now()
    const food = shiftedSearch(now).find(({ servings }) => servings.some(({ day }) => day >= localDay(now)))
    test.skip(!food, "the build's menus serve nothing to search")
    await routeMenus(page, now)
    await routeSearch(page, now)
    await open(page, fixture.origin, "/dining/")
    const { search, food: item } = dining(page)
    await search.fill(food!.name)
    await item(food!.name).first().getByRole("button").first().click()
    // Followed to the menu that serves it, the search put away
    await expect(search).toHaveValue("")
    await expect(item(food!.name).first()).toBeVisible()
    await expect(item(food!.name).first().locator("details")).toHaveAttribute("open", "")
    await page.goBack()
    await expect(page).toHaveURL(/\/dining\//)
    await expect(search).toHaveValue(food!.name)
    await page.goForward()
    await expect(search).toHaveValue("")
    await expect(item(food!.name).first().locator("details")).toHaveAttribute("open", "")
  })

  test("[DINE-04] following a result to another hall's menu doesn't change the hall remembered", async ({ persistentContext, fixture }) => {
    const page = persistentContext.pages()[0]
    const now = Date.now()
    const food = shiftedSearch(now).find(({ servings }) => servings.some(({ hall, day }) => hall === other.id && day >= localDay(now)))
    test.skip(!food, "the build's second hall serves nothing to search")
    await routeMenus(persistentContext, now)
    await routeSearch(persistentContext, now)
    await open(page, fixture.origin, "/dining/")
    const { search, food: item, chosen } = dining(page)
    await expect(chosen("Dining hall")).toContainText(home.name)
    await search.fill(food!.name)
    await item(food!.name).first().getByRole("button", { name: new RegExp(` · ${other.name.split(" ")[0]} · `) }).first().click()
    await expectRememberedHall(page, fixture.origin)
  })

  test("[G-70] a link to a hall's menu shows it without changing the hall remembered", async ({ persistentContext, fixture }) => {
    const page = persistentContext.pages()[0]
    await routeMenus(persistentContext, Date.now())
    await open(page, fixture.origin, `/dining/?hall=${other.id}`)
    await expectRememberedHall(page, fixture.origin)
  })

  test("[DINE-05] a result served on the same weekday this week and next says which is which", async ({ page, fixture }) => {
    const now = Date.now()
    const foods = shiftedSearch(now)
    const food = foods.find(({ name }) => foods.filter(each => each.name === name).length === 1)
    test.skip(!food, "the build's menus serve no food of a name of its own")
    const on = (days: number) => ({ hall: home.id, day: addDays(localDay(now), days), meal: "breakfast" })
    await page.clock.setFixedTime(now)
    await routeMenus(page, now)
    await routeSearch(page, now, foods => foods.map(each => each.name === food!.name ? { ...each, servings: [on(2), on(9)] } : each))
    await open(page, fixture.origin, "/dining/")
    const { search, food: item } = dining(page)
    await search.fill(food!.name)
    const chips = item(food!.name).getByRole("button")
    await expect(chips).toHaveCount(2)
    const [soon, later] = await chips.allInnerTexts()
    expect(soon).toContain(home.name.split(" ")[0])
    expect(later, "next week's chip").not.toBe(soon)
  })
})

test("[G-69] the foods a meal shows under each diet and allergen filter are those of its menu that pass it", async ({ page, fixture }) => {
  const now = tuesday("12:00")
  const lunch = mealsOn(now, home.id, localDay(now)).find(({ meal }) => meal === "lunch")
  test.skip(!lunch, "the build's first hall has no lunch on its menus' first day")
  await page.clock.setFixedTime(now)
  await routeMenus(page, now)
  await open(page, fixture.origin, "/dining/")
  const { chosen, filters, foods, main } = dining(page)
  await expect(chosen("Meal")).toHaveText("Lunch")
  await expect.poll(foods).toEqual(lunch!.stations.flatMap(({ foods }) => foods.map(({ name }) => name)))
  await filters.click()
  for (const [kind, item] of [...menus!.diets.map(diet => ["diets", diet] as const), ...menus!.contains.map(item => ["avoid", item] as const)]) {
    const chip = main.getByRole("button", { name: item, exact: true })
    const only = { diets: new Set(kind === "diets" ? [item] : []), avoid: new Set(kind === "avoid" ? [item] : []) }
    await chip.click()
    await expect(chip).toHaveAttribute("aria-pressed", "true")
    await expect.poll(foods, `${kind} ${item}`).toEqual(lunch!.stations.flatMap(({ foods }) => foods.filter(food => passes(food, only)).map(({ name }) => name)))
    await chip.click()
    await expect(chip).toHaveAttribute("aria-pressed", "false")
  }
})

test("[G-19] a day's menu that fails to load says it's trying again, and shows once it comes, with no reload", async ({ page, fixture }) => {
  const now = tuesday("12:00")
  const day = shiftedMenus(now)?.days[home.id]?.[localDay(now)]
  test.skip(!day, "the build's first hall has no menu on its first day")
  await page.clock.install({ time: now })
  await routeMenus(page, now)
  let asked = 0
  await page.route(`**${fileUrl(day!.file)}`, route => asked++ ? route.fallback() : route.fulfill({ status: 500, body: "Down" }))
  await open(page, fixture.origin, "/dining/")
  const { main } = dining(page)
  await expect(main.getByText("Couldn't load the menus yet. Trying again…")).toBeVisible()
  await mark(page)
  // Forward to the retry, and no further, as a retry left unanswered for 15 s of the page's time has stalled
  await expect.poll(async () => {
    if (asked < 2)
      await page.clock.fastForward(5_000)
    return asked
  }).toBeGreaterThanOrEqual(2)
  await expect(station(page)).toBeVisible()
  await expect(main).not.toContainText("Trying again")
  expect(await isMarked(page), "the same document, never reloaded").toBe(true)
})

test.describe("the map's words for a hall", () => {
  // Two loads, which a throwaway WebKit context would lose the page's kept things between
  test("[DINE-10] a hall closed for the night opens tomorrow at its hour, in the map's words as in dining's", async ({ persistentContext, fixture }) => {
    const page = persistentContext.pages()[0]
    const now = tuesday("21:05")
    const tomorrow = addDays(localDay(now), 1)
    const opens = clockOf(tomorrow, spansOn(menus!.hours[home.id], tomorrow, EVERY_DAY)![0][0])
    await page.clock.setFixedTime(now)
    await routeMenus(page, now)
    await open(page, fixture.origin, "/dining/")
    await expect(dining(page).main).toContainText(new RegExp(`opens tomorrow ${opens}`))
    await open(page, fixture.origin, urlOf({ kind: "dining" }))
    await expect(hallRow(page, home.name)).toBeVisible()
    await expect(hallRow(page, home.name)).toContainText(new RegExp(`tomorrow ${opens}`, "i"))
  })

  test("[DINE-10] an open hall is open until its hour, in the map's words as in dining's", async ({ persistentContext, fixture }) => {
    const page = persistentContext.pages()[0]
    const now = tuesday("12:00")
    const closes = clockOf(localDay(now), spansOn(menus!.hours[home.id], localDay(now), EVERY_DAY)![0][1])
    await page.clock.setFixedTime(now)
    await routeMenus(page, now)
    await open(page, fixture.origin, "/dining/")
    await expect(dining(page).main).toContainText(new RegExp(`Open until ${closes}`))
    await open(page, fixture.origin, urlOf({ kind: "dining" }))
    await expect(hallRow(page, home.name)).toContainText(new RegExp(`Open .*${closes}`))
    await expect(hallRow(page, home.name)).toContainText(new RegExp(`Open until ${closes}`))
  })
})

test.describe("menus read a while ago", () => {
  test("[DINE-11] by evening, a menu read before dawn says its dishes may have changed since", async ({ page, fixture }) => {
    const read = tuesday("03:25")
    await page.clock.setFixedTime(tuesday("17:15"))
    await routeMenus(page, read)
    await open(page, fixture.origin, "/dining/")
    const { main, updated } = dining(page)
    await expect(station(page)).toBeVisible()
    await expect(updated).toContainText(new RegExp(clockOf(localDay(read), 3 * 60 + 25)))
    await expect(main.getByText(/may have changed/i).first()).toBeVisible()
  })

  test("at lunch, a menu read before dawn says nothing of its dishes changing, as it's that morning's", async ({ page, fixture }) => {
    await page.clock.setFixedTime(tuesday("12:30"))
    await routeMenus(page, tuesday("03:25"))
    await open(page, fixture.origin, "/dining/")
    await expect(station(page)).toBeVisible()
    await expect(dining(page).main.getByText(/may have changed/i)).toHaveCount(0)
  })

  test("[DINE-12] menus read weeks ago say the date they were read, not a weekday alone", async ({ page, fixture }) => {
    const read = tuesday("03:25") - 28 * DAY
    await page.clock.setFixedTime(tuesday("09:00"))
    await routeMenus(page, read)
    await open(page, fixture.origin, "/dining/")
    const { updated } = dining(page)
    await expect(updated).toContainText(new RegExp(clockOf(localDay(read), 3 * 60 + 25)))
    await expect(updated).toContainText(dateOf(read))
  })
})

test.describe("offline, under the service worker", () => {
  test.use({ serviceWorkers: "allow" })

  test("[DINE-06] after one visit online, the next day's menu shows with no signal, or the page says it's offline", async ({ persistentContext, fixture }) => {
    // No route answers under the worker, so the clock is set to the first day the build's own menus are for
    const first = Object.values(menus!.days).flatMap(days => Object.keys(days)).sort()[0]
    test.skip(Object.keys(menus!.days[home.id] ?? {}).length < 2, "the build's first hall has a menu for one day alone")
    await skewClock(persistentContext, atClock(first, "12:00") - Date.now())
    const page = persistentContext.pages()[0]
    await open(page, fixture.origin, `/dining/?hall=${home.id}`)
    await controlled(page)
    await expect(station(page)).toBeVisible()
    await cacheSettled(page)
    await page.reload()
    await expect(station(page)).toBeVisible()
    await setOffline(persistentContext, fixture, true)
    const { group, main } = dining(page)
    await group("Day").getByRole("button").nth(1).click()
    await expect(station(page).or(main.getByText(/offline|Trying again/i)).first()).toBeVisible()
    await expect(main).not.toContainText("Trying again")
  })
})
