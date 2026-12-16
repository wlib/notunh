// The days after today on a phone: Today ends with tomorrow as a card, saying how many events and what it leads with,
// and a tile for each day after, gold where something of yours is on; a tap on either opens the week scrolled to that
// day, under its name, with the day in the link, and the week's strip jumps to a day and lights it. Events are made
// relative to now, so the days are always the coming ones. Screenshots go to NOTUNH_SHOTS when it's set

import { test as base, expect, devices, type Page } from "@playwright/test"
import { addDays, atClock, localDay } from "../../src/shared/time.mts"
import { type Fixture, open, shoot, startFixture } from "./fixture.mts"

const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!)
    await use(fixture)
    await fixture.close()
  }
})

// A phone, with every other origin out of reach
const { defaultBrowserType, ...phone } = devices["iPhone 13"]
test.use({ ...phone, viewport: { width: 390, height: 844 }, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" }, timezoneId: "America/New_York" })

const event = (id: string, title: string, day: string, time: string) =>
  ({ id, title, start: atClock(day, time), end: atClock(day, time) + 3_600_000, place: "Huddleston Hall", where: "Huddleston Hall", source: "25live", url: "https://example.com/" })

/** Two events tomorrow, one three days on, and nothing the days between */
const withDays = (page: Page, today: string) =>
  page.route(/\/assets\/events-[\w-]+\.json$/, route => route.fulfill({ json: {
    fetched: Date.now(),
    events: [
      event("test:tomorrow-1", "Honors Drop In Advising", addDays(today, 1), "11:00"),
      event("test:tomorrow-2", "Study Abroad Fair", addDays(today, 1), "14:00"),
      event("test:later", "Poetry Night", addDays(today, 3), "19:00")
    ]
  } }))

test("tomorrow's card and a later day's tile each open the week at that day, which the strip lights", async ({ page, fixture }) => {
  const today = localDay(Date.now())
  await withDays(page, today)
  await open(page, fixture.origin)

  const ahead = page.getByRole("region", { name: "Coming up" })
  const tomorrow = ahead.locator(".tomorrow")
  await expect(tomorrow).toContainText("2 events")
  await expect(tomorrow).toContainText("Honors Drop In Advising")
  await expect(tomorrow).toContainText("Study Abroad Fair")
  const tiles = ahead.getByRole("list", { name: "Later this week" }).getByRole("button")
  await expect(tiles).toHaveCount(5)
  await expect(tiles.nth(1)).toContainText("1 event")
  await expect(tiles.nth(0)).toContainText("0 events")
  await ahead.scrollIntoViewIfNeeded()
  await shoot(page, "days-ahead")

  // Tomorrow's card opens the week at tomorrow, its events in view under its name
  await tomorrow.click()
  await expect(page).toHaveURL(new RegExp(`/map/week\\?day=${addDays(today, 1)}$`))
  const tomorrowPart = page.getByRole("region", { name: /^Tomorrow/ })
  await expect(tomorrowPart.getByRole("heading")).toBeInViewport()
  await expect(tomorrowPart.locator(".row", { hasText: "Honors Drop In Advising" })).toBeInViewport()
  await expect(page.locator(".week-strip [aria-current]")).toHaveText("Tomorrow")

  // Back, and the tile three days on opens the week there
  await page.goBack()
  await expect(ahead).toBeVisible()
  await tiles.nth(1).click()
  await expect(page).toHaveURL(new RegExp(`/map/week\\?day=${addDays(today, 3)}$`))
  const later = page.locator(`#week-${addDays(today, 3)}`)
  await expect(later.getByRole("heading")).toBeInViewport()
  await expect(later.locator(".row", { hasText: "Poetry Night" })).toBeInViewport()
  await expect(page.locator(".week-strip [aria-current]")).toHaveAttribute("href", `#week-${addDays(today, 3)}`)
  await expect(page.locator(".week-strip [aria-current]")).toBeInViewport({ ratio: 1 })
  await shoot(page, "week-day")

  // The strip jumps back to today, lit, and the link says so
  await page.locator(".week-strip").getByText("Today").click()
  await expect(page.locator(`#week-${today}`).getByRole("heading")).toBeInViewport()
  await expect(page.locator(".week-strip [aria-current]")).toHaveText("Today")
  await expect(page).toHaveURL(new RegExp(`/map/week\\?day=${today}$`))
})

test("a day with something of yours is gold on the home and in the week's strip", async ({ page, fixture }) => {
  const today = localDay(Date.now())
  await withDays(page, today)
  await open(page, fixture.origin, "/map/week")
  // Starred from the week's page
  await page.locator(`#week-${addDays(today, 3)}`).getByRole("button", { name: /Save Poetry Night/ }).click()
  await expect(page.locator(`.week-strip .chip.gold[href="#week-${addDays(today, 3)}"]`)).toBeVisible()
  await page.getByRole("button", { name: /Back to/ }).click()
  const tiles = page.getByRole("list", { name: "Later this week" }).locator(".day-tile")
  await expect(tiles.nth(1)).toHaveClass(/gold/)
  await expect(tiles.nth(0)).not.toHaveClass(/gold/)
})

test("a link to a day no longer in the week, as one kept from days ago, opens the week at today", async ({ page, fixture }) => {
  const today = localDay(Date.now())
  await withDays(page, today)
  await open(page, fixture.origin, `/map/week?day=${addDays(today, -3)}`)
  await expect(page.locator(".week-strip [aria-current]")).toHaveText("Today")
  await expect(page.locator(`#week-${today}`).getByRole("heading")).toBeInViewport()
})

test("the strip lights the day being read in full and those after it less, always the one whose name is at the top, or a day tapped till the page is moved, and keeps still while the day's the same", async ({ page, fixture }) => {
  const today = localDay(Date.now())
  await page.route(/\/assets\/events-[\w-]+\.json$/, route => route.fulfill({ json: {
    fetched: Date.now(),
    events: [1, 2, 3].flatMap(away => [8, 10, 12, 14, 16, 18].map(hour =>
      event(`test:${away}-${hour}`, `Talk ${hour} of day ${away}`, addDays(today, away), `${String(hour).padStart(2, "0")}:00`)))
  } }))
  await open(page, fixture.origin, "/map/week")
  await expect(page.getByRole("heading", { name: "This week" })).toBeInViewport()
  const strip = page.locator(".week-strip")
  const body = page.locator(".panel-body")
  const chips = strip.getByRole("link")
  await expect(chips).toHaveCount(7)
  const lights = () => chips.evaluateAll(chips => chips.map(chip => Number(getComputedStyle(chip).getPropertyValue("--light"))))
  /** The day lit in full, of which there's one but as one gives way to the next */
  const lit = async () => (await lights()).flatMap((light, day) => light === 1 ? [day] : [])
  /** px from where the strip ends to where a day starts */
  const gap = (away: number) => page.locator(`#week-${addDays(today, away)}`).evaluate(part =>
    part.getBoundingClientRect().top - document.querySelector(".week-top")!.getBoundingClientRect().bottom)

  /** Scrolls a day to so many px under the strip, twice over, as the strip moves with the page till it sticks */
  const bring = async (away: number, under: number) => {
    for (let i = 0; i < 2; i++)
      await body.evaluate((body, by) => { body.scrollTop += by }, await gap(away) - under)
  }

  // At the top, today in full, and each day after it less, however many are in view
  await expect.poll(lit).toEqual([0])
  const [, next, after] = await lights()
  expect(next).toBeLessThan(1)
  expect(after).toBeLessThanOrEqual(next)

  // A long day stays the one lit all through it, the strip still, till the next is nearly at the top
  await bring(1, -2)
  await expect.poll(lit).toEqual([1])
  const left = () => strip.evaluate(strip => strip.scrollLeft)
  await page.waitForTimeout(600)
  const was = await left()
  await body.evaluate(body => { body.scrollTop += 60.4 })
  await expect.poll(lit).toEqual([1])
  expect(await left()).toBe(was)
  await bring(2, 20)
  await expect.poll(lit).toEqual([2])

  // At the foot, the day whose name is at the top is still the one lit
  await body.evaluate(body => { body.scrollTop = body.scrollHeight })
  await expect.poll(async () => {
    const [day] = await lit()
    // To within a name's height, over which one gives way to the next
    return await gap(day) < 40 && (day === 6 || await gap(day + 1) > 0)
  }).toBe(true)

  // One of those tapped is the one lit, though the page can't go there
  await chips.nth(5).click()
  await expect.poll(lit).toEqual([5])

  // Back up to a day whose name was stuck at its end, to its start
  await chips.nth(1).evaluate(chip => (chip as HTMLElement).click())
  await expect(strip.locator("[aria-current]")).toHaveText("Tomorrow")
  await expect.poll(async () => Math.abs(await gap(1))).toBeLessThanOrEqual(1)
})

test("a row that scrolls sideways scrolls no other way", async ({ page, fixture }) => {
  for (const path of ["/map/ahead", "/map/explore", "/map/week"]) {
    await open(page, fixture.origin, path)
    const rows = page.locator(".view .sideways").filter({ visible: true })
    await expect(rows.first()).toBeVisible()
    for (const row of await rows.all())
      expect(await row.evaluate(row => {
        row.scrollTop = 100
        return { class: row.className, scrolled: row.scrollTop, over: getComputedStyle(row).overflowX === "auto" ? row.scrollHeight - row.clientHeight : 0 }
      })).toMatchObject({ scrolled: 0, over: 0 })
  }
})
