// Laundry, on a phone, with every room answered by the specs' own fixtures and never the Worker or the vendor: the
// list at /laundry/, a room's page, and the map's Campus line, Laundry page, and a residence hall's place. Each is
// one page against counts and machines as of the page's own clock: what a room usually is this hour, counts that
// have aged, counts that can't be had, a room with no machines, a machine past its end, and what the rows, stars, and
// tiles are called. The known bugs are tests of what's right, marked as failing

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { ROOMS, pathOf } from "../../../src/laundry/rooms.mts"
import { slotOf, unpack } from "../../../src/laundry/model.mts"
import { HOUR } from "../../../src/shared/time.mts"
import { sheet } from "../support/app.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { routeRooms } from "../support/data.mts"
import { routeCounts, routeUsual, sharedHall, summariesOf, takenOf, usualOf, weekOf } from "./laun.support.mts"

// A route answers only where no service worker does
test.use({ ...phone, serviceWorkers: "block" })

const [first, second] = ROOMS

/** A time as a page says it, "1:20 PM", whatever space the engine puts before its AM or PM */
const clockTime = (at: number) =>
  new RegExp(new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(at).replace(/\s/g, "\\s"))

/** A room's row in a list, the laundry page's or the map's, by its name */
const rowOf = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) })

/** A machine's tile on a room's page, by its number */
const tileOf = (page: Page, number: string) =>
  page.getByRole("listitem").filter({ has: page.getByText(number, { exact: true }) })

/** The list's last line, which says how fresh the counts are, in whichever words */
const listFoot = (page: Page) =>
  page.getByText(/Select a room/)

/** A room's machines, as its page asks for them */
const ROOM = /\/api\/laundry\/rooms\/[^/?]+/

/** A usual week's bars, which are drawn for the eye alone and have no role */
const BARS = "rect"

test.describe("the list of rooms", () => {
  test("[G-71] a room's usual hours are bars as tall as the share of its machines usually free, today's hours of the week it was given", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    // A week that differs by the hour, more free than there are machines in some
    const week = weekOf(4, { free: 2, any: 0.9 }, Object.fromEntries(Array.from({ length: 168 }, (_, slot) => [slot, { free: slot % 7, any: 0.9 }])))
    await routeUsual(page, usualOf(now, { [first.id]: week }))
    await routeCounts(page, () => summariesOf(now, ROOMS))
    await routeRooms(page, () => now)
    await open(page, fixture.origin, pathOf(first.id))
    const { hours, total } = unpack(week)!
    const day = slotOf(now) - slotOf(now) % 24
    for (const kind of ["washers", "dryers"]) {
      const bars = page.getByRole("figure", { name: kind }).locator(BARS)
      await expect(bars).toHaveCount(24)
      const heights = await bars.evaluateAll(bars => bars.map(bar => Number(bar.getAttribute("height"))))
      heights.forEach((height, i) => expect(height).toBeCloseTo(Math.max(1, 40 * Math.min(1, hours[day + i].free / total)), 6))
    }
  })

  test("[LAUN-01] a room whose machines are each taken most of this hour of the week is usually busy now, and one whose machines mostly stand free is usually quiet", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeUsual(page, usualOf(now, {
      [first.id]:  weekOf(6, takenOf(6, 0.1), { [slotOf(now)]: takenOf(6, 0.85) }),
      [second.id]: weekOf(6, takenOf(6, 0.1))
    }))
    await routeCounts(page, () => summariesOf(now, ROOMS))
    await open(page, fixture.origin, "/laundry/")
    await expect(rowOf(page, second.name)).toContainText("Usually quiet now")
    await expect(rowOf(page, first.name)).not.toContainText("Usually quiet now")
    await expect(rowOf(page, first.name)).toContainText("Usually busy now")
  })

  test("counts made over half an hour ago say when they're from, and fresh ones that they update", async ({ persistentContext, fixture }) => {
    // Two loads, which a throwaway WebKit context forgets your things between
    const page = persistentContext.pages()[0]
    const now = Date.now()
    await page.clock.setFixedTime(now)
    const fresh = await routeCounts(page, () => summariesOf(now, ROOMS))
    await open(page, fixture.origin, "/laundry/")
    await expect(rowOf(page, first.name)).toContainText("2 of 6 washers free")
    await expect(rowOf(page, first.name)).toContainText("1 of 5 dryers free")
    await expect(listFoot(page)).toContainText("Counts update every few minutes")

    await fresh.off()
    await routeCounts(page, () => summariesOf(now, ROOMS, { madeAgo: 3 * HOUR, seenAgo: 3 * HOUR }))
    await page.reload()
    await expect(listFoot(page)).toContainText("Showing counts from")
    await expect(listFoot(page)).toContainText(clockTime(now - 3 * HOUR))
  })

  test("[LAUN-02] counts answered just now of rooms last seen three hours ago say when they're from", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS, { seenAgo: 3 * HOUR }))
    await open(page, fixture.origin, "/laundry/")
    await expect(rowOf(page, first.name)).toContainText("2 of 6 washers free")
    await expect(listFoot(page)).toBeVisible()
    await expect(listFoot(page)).toContainText("Showing counts from")
  })

  test("[LAUN-03] counts that couldn't be had on the first ask aren't said to update every few minutes", async ({ page, fixture }) => {
    const counts = await routeCounts(page, () => 500)
    await open(page, fixture.origin, "/laundry/")
    await expect(rowOf(page, first.name)).toBeVisible()
    await expect.poll(counts.fired).toBeGreaterThan(0)
    await expect(listFoot(page)).toBeVisible()
    await expect(listFoot(page)).not.toContainText("Counts update every few minutes")
  })

  test("[LAUN-03] counts that couldn't be had on the first ask are asked for again within a minute", async ({ page, fixture }) => {
    await page.clock.install()
    const now = () => Date.now()
    const counts = await routeCounts(page, nth => nth ? summariesOf(now(), ROOMS) : 500)
    await open(page, fixture.origin, "/laundry/")
    await expect(rowOf(page, first.name)).toBeVisible()
    await expect.poll(counts.fired).toBe(1)
    // A minute in 15 s steps, stopping once asked again, as a further step would time out the ask in flight
    for (let step = 0; step < 4 && counts.fired() < 2; step++) {
      await page.clock.fastForward(15_000)
      await page.waitForTimeout(250)
    }
    await expect.poll(counts.fired).toBeGreaterThan(1)
    await expect(rowOf(page, first.name)).toContainText("2 of 6 washers free")
  })
})

test.describe("a room's page", () => {
  test("[G-20] a room that can't be reached says so, and is asked again in half a minute, when its machines show", async ({ page, fixture }) => {
    await page.clock.install()
    await routeCounts(page, () => summariesOf(Date.now(), ROOMS))
    await page.route(ROOM, route => route.fulfill({ status: 500, body: "Down" }))
    await open(page, fixture.origin, pathOf(first.id))
    await expect(page.getByText("Couldn't reach this room's machines")).toBeVisible()
    await page.unroute(ROOM)
    // On the page's own clock, which the test's has run beside since the page opened
    await routeRooms(page, () => Date.now() + 30_000)
    for (let step = 0; step < 2; step++)
      await page.clock.fastForward(15_000)
    await expect(page.getByText(/Machine status updated at/)).toBeVisible()
    await expect(page.getByRole("heading", { name: "1 of 2 washers free" })).toBeVisible()
    await expect(page.getByText("Couldn't reach this room's machines")).toBeHidden()
  })

  test("[LAUN-05] a room answered with no machines says it has none listed", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, []))
    await routeRooms(page, () => now, [])
    await open(page, fixture.origin, pathOf(first.id))
    await expect(page.getByRole("heading", { name: first.name })).toBeVisible()
    await expect(page.getByText(/Machine status updated at/)).toBeVisible()
    await expect(page.getByText(/no machines/i)).toBeVisible()
  })

  test("[LAUN-06] a dryer whose reported end passed five minutes ago is worded as done by now, not as a minute from done", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS))
    // Numbers no time of day has in it, as a tile's found by its number alone
    await routeRooms(page, () => now, [
      { kind: "dryer", number: "117", status: "running", raw: "IN_USE", remaining: 10 * 60, ago: 15 * 60_000 },
      { kind: "dryer", number: "118", status: "running", raw: "IN_USE", remaining: 30 * 60, ago: 15 * 60_000 }
    ])
    await open(page, fixture.origin, pathOf(first.id))
    // One short of its end counts down to it
    await expect(tileOf(page, "118")).toContainText(/15 min/)
    await expect(tileOf(page, "118")).toContainText(clockTime(now + 15 * 60_000))
    await expect(tileOf(page, "117")).toBeVisible()
    await expect(tileOf(page, "117")).toContainText(/done|finish/i)
  })

  test("[LAUN-09] a machine's tile says which kind it is with its number: \"Washer 2, 20 min, until …\"", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS))
    await routeRooms(page, () => now, [{ kind: "washer", status: "free", raw: "AVAILABLE" }, { kind: "washer", status: "running", raw: "IN_USE", remaining: 20 * 60, ago: 0 }])
    await open(page, fixture.origin, pathOf(first.id))
    const tile = tileOf(page, "2")
    await expect(tile).toContainText(/20 min/)
    await expect(tile).toContainText(clockTime(now + 20 * 60_000))
    // As a label of the tile's own, or as words in it, which a screen reader reads either way
    await expect.poll(async () => await tile.getAttribute("aria-label") ?? (await tile.textContent())!.trim()).toMatch(/^Washer 2\b/i)
  })
})

test.describe("on the map", () => {
  test("[LAUN-02] Laundry's \"as of\" is when the rooms were last seen, not when the answer was made", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS, { seenAgo: 3 * HOUR }))
    await open(page, fixture.origin, "/map/laundry")
    const { panel, heading } = sheet(page)
    await expect(heading).toHaveText("Laundry")
    await expect(panel.getByText(/as of/)).toContainText(`${ROOMS.length * 2} washers and ${ROOMS.length} dryers free`, { useInnerText: true })
    await expect(panel.getByText(/as of/)).toContainText(new RegExp(`as of ${clockTime(now - 3 * HOUR).source}`))
  })

  test("[LAUN-04] a room's row on Laundry says which count is washers and which dryers", async ({ page, fixture }) => {
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS))
    await open(page, fixture.origin, "/map/laundry")
    await expect(sheet(page).heading).toHaveText("Laundry")
    const row = rowOf(page, first.name).getByRole("button").or(rowOf(page, first.name).getByRole("link")).first()
    await expect(row).toContainText("2 of 6")
    await expect(row).toContainText("1 of 5")
    await expect(row).toHaveAccessibleName(/2 of 6 washers.*1 of 5 dryers/i)
  })

  test("[LAUN-08] a room's star is one toggle with one name, a verb, on the laundry page and on the map", async ({ persistentContext, fixture }) => {
    // Two loads, which a throwaway WebKit context forgets your things between
    const page = persistentContext.pages()[0]
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS))
    /** The room's star, by either of its names */
    const star = () => rowOf(page, first.name).getByRole("button", { name: new RegExp(`^(Favorite ${first.name}|${first.name} is my hall)$`) })
    await open(page, fixture.origin, "/laundry/")
    await expect(star()).toHaveAttribute("aria-pressed", "false")
    await expect(star()).toHaveAccessibleName(`Favorite ${first.name}`)
    await page.goto(`${fixture.origin}/map/laundry`)
    await expect(sheet(page).heading).toHaveText("Laundry")
    await expect(star()).toHaveAttribute("aria-pressed", "false")
    await expect(star()).toHaveAccessibleName(`Favorite ${first.name}`)
  })

  test("[LAUN-07] the home's Campus line counts halls, or says rooms, where one hall has two rooms", async ({ page, fixture }) => {
    test.skip(!sharedHall, "the build has no hall with two laundry rooms")
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, sharedHall!.rooms))
    await open(page, fixture.origin)
    const line = page.getByRole("list", { name: "Campus" }).getByRole("button", { name: /^Laundry/ })
    await expect(line).toContainText("A washer free in")
    const rooms = sharedHall!.rooms.length
    await expect(line).toContainText(new RegExp(`A washer free in (1 of 1 hall|${rooms} of ${rooms} rooms)`), { useInnerText: true })
  })

  test("a residence hall's place leads with each of its rooms' washers and dryers free", async ({ page, fixture }) => {
    test.skip(!sharedHall, "the build has no hall with two laundry rooms")
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await routeCounts(page, () => summariesOf(now, ROOMS))
    await open(page, fixture.origin, sharedHall!.path)
    const { panel, heading } = sheet(page)
    await expect(heading).toHaveText(sharedHall!.name)
    for (const room of sharedHall!.rooms)
      await expect(panel.getByRole("heading", { name: `Laundry · ${room.name}` })).toBeVisible()
    await expect(panel.getByText("2 of 6 free")).toHaveCount(sharedHall!.rooms.length)
    await expect(panel.getByText("1 of 5 free")).toHaveCount(sharedHall!.rooms.length)
  })

  test("[LAUN-03] a residence hall's place says its counts couldn't be checked when the first ask fails, within ten seconds", async ({ page, fixture }) => {
    test.skip(!sharedHall, "the build has no hall with two laundry rooms")
    const counts = await routeCounts(page, () => 500)
    await open(page, fixture.origin, sharedHall!.path)
    const { panel, heading } = sheet(page)
    await expect(heading).toHaveText(sharedHall!.name)
    await expect(panel.getByRole("heading", { name: `Laundry · ${sharedHall!.rooms[0].name}` })).toBeVisible()
    await expect.poll(counts.fired).toBeGreaterThan(0)
    await expect(panel.getByText("Checking…").first()).toBeHidden({ timeout: 10_000 })
    await expect(panel).toContainText(/couldn.t be checked/i)
  })

  test("[LAUN-03] a residence hall's place asks again within a minute of a first ask that failed, and shows the counts", async ({ page, fixture }) => {
    test.skip(!sharedHall, "the build has no hall with two laundry rooms")
    await page.clock.install()
    const counts = await routeCounts(page, nth => nth ? summariesOf(Date.now(), ROOMS) : 500)
    await open(page, fixture.origin, sharedHall!.path)
    const { panel, heading } = sheet(page)
    await expect(heading).toHaveText(sharedHall!.name)
    await expect.poll(counts.fired).toBe(1)
    // A minute in 15 s steps, stopping once asked again, as a further step would time out the ask in flight
    for (let step = 0; step < 4 && counts.fired() < 2; step++) {
      await page.clock.fastForward(15_000)
      await page.waitForTimeout(250)
    }
    await expect.poll(counts.fired).toBeGreaterThan(1)
    await expect(panel.getByText("2 of 6 free")).toHaveCount(sharedHall!.rooms.length)
  })
})
