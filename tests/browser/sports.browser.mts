// UNH's teams' scores on a phone, from the build's games, the night's or the fixtures': Campus's line with the latest
// result, which opens every result a day at a time, newest first, and the next games while there are some; a game's
// page with its final score; and search finding a sport's results and the page

import { test as base, expect, devices } from "@playwright/test"
import { type Fixture, open, shoot, startFixture } from "./fixture.mts"
import { named, patternOf } from "./support/data.mts"
import { type GameEvent, againstOf, gamesIn, nextGames, results, scoreOf, sideOf } from "../../src/map/sports.mts"
import type { EventsData } from "../../src/social/event.mts"
import { DAY, HOUR, localDay } from "../../src/shared/time.mts"

const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!)
    await use(fixture)
    await fixture.close()
  }
})

// A phone, with every other origin, like Umo and the map's tiles, out of reach, and no service worker, which would
// answer in place of a route
const { defaultBrowserType, ...phone } = devices["iPhone 13"]
test.use({ ...phone, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" }, timezoneId: "America/New_York", serviceWorkers: "block" })

/**
 * The build's games, the night's or the fixtures', Athletics' list and the home games among the events, as the page
 * has them, and those played, newest first
 */
const data = named<EventsData>("events")
const games = data ? gamesIn(data) : []
const played = results(games)
const [latest] = played

/** A game's line under its sport: "vs Maine · Home" */
const lineOf = (game: GameEvent) =>
  `${againstOf(game.game)}${againstOf(game.game) && " · "}${sideOf(game.game)}`

test.skip(!latest, "the build has no game played")

test("Campus says the latest result, which opens the scores, newest first a day at a time", async ({ page, fixture }) => {
  await open(page, fixture.origin, "/map/")
  const row = page.getByRole("list", { name: "Campus" }).getByRole("button", { name: /Sports/ })
  const { result, sport } = latest.game
  await expect(row).toContainText(`${scoreOf(result!)}${result!.outcome === "placed" ? " place" : ""}${againstOf(latest.game) && ` ${againstOf(latest.game)}`} · ${sport}`)
  await row.scrollIntoViewIfNeeded()
  await shoot(page, "sports-campus")
  await row.click()
  await expect(page).toHaveURL(/\/map\/sports$/)
  const view = page.locator(".view")
  await expect(view.getByRole("heading", { level: 1 })).toHaveText("Sports")
  const days = view.locator("ul.rows[data-day]")
  await expect(days.first()).toHaveAttribute("data-day", localDay(latest.start))
  const labels = await days.evaluateAll(lists => lists.map(list => list.getAttribute("data-day")!))
  expect(labels).toEqual([...labels].sort().reverse())
  const first = days.first().locator(".row").first()
  await expect(first).toContainText(sport)
  await expect(first).toContainText(lineOf(latest))
  await expect(first.locator(".score")).toHaveText(scoreOf(result!))
  // Next leads only while a game's to come
  await expect(view.getByRole("heading", { name: "Next" })).toHaveCount(nextGames(games, Date.now()).length > 0 ? 1 : 0)
  await shoot(page, "sports")
})

test("before a game, the scores lead with it as next", async ({ page, fixture }) => {
  // The latest game, as if it were tomorrow and yet to be played, and the only one to come
  const ahead = { ...latest, start: Date.now() + DAY, end: Date.now() + DAY + 2 * HOUR, game: { ...latest.game, result: undefined } }
  await page.route(patternOf("events"), route => route.fulfill({ json: { ...data, events: data!.events.filter(event => !event.game), games: [ahead, ...played.slice(1)] } }))
  await open(page, fixture.origin, "/map/sports")
  const view = page.locator(".view")
  await expect(view.getByRole("heading", { name: "Next" })).toBeVisible()
  const next = view.locator("ul.rows").first().locator(".row")
  await expect(next).toHaveCount(1)
  await expect(next).toContainText(latest.game.sport)
  await expect(next).toContainText(lineOf(latest))
  await shoot(page, "sports-next")
})

test("a game played opens on its final score, with nothing to save or get there by", async ({ page, fixture }) => {
  // The newest game with a score rather than a place
  const game = played.find(({ game }) => game.result?.outcome !== "placed")
  test.skip(!game, "the build has no game with a score")
  await open(page, fixture.origin, "/map/sports")
  await page.locator(`.view ul.rows[data-day="${localDay(game!.start)}"] .row`).nth(played.filter(({ start }) => localDay(start) === localDay(game!.start)).indexOf(game!)).click()
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`/map/event/${game!.id}`)
  const view = page.locator(".view")
  await expect(view.getByRole("heading", { level: 1 })).toHaveText(`${game!.game.sport} ${againstOf(game!.game)}`.trim())
  await expect(view.locator(".score")).toHaveText(scoreOf(game!.game.result!))
  await expect(view).toContainText("Final")
  await expect(view.getByRole("button", { name: /Directions|Save/ })).toHaveCount(0)
  await shoot(page, "sports-game")
})

test("search finds a sport's results, and the page of them all", async ({ page, fixture }) => {
  await open(page, fixture.origin, "/map/")
  const search = page.getByPlaceholder("Search campus")
  await search.tap()
  // The latest game's sport, whose newest result is that game
  await search.fill(latest.game.sport.toLocaleLowerCase())
  const found = page.getByRole("region", { name: "Sports" })
  await expect(found.locator(".score").first()).toHaveText(scoreOf(latest.game.result!))
  await shoot(page, "sports-search")
  await search.fill("scores")
  await found.getByRole("button", { name: /All scores/ }).tap()
  await expect(page).toHaveURL(/\/map\/sports$/)
})
