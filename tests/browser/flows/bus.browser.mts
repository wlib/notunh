// A stop's page, a bus's, and the list of routes on a phone, a page each, against a timetable of the spec's own that
// runs every day and Umo answered from it (trip.support.mts): a stop's rows and their headsigns, the last bus of the
// night, a row's way to its bus, a bus's stops still to come, what's said when Umo can't be reached or the timetable
// has run out, and how often Umo is asked. Each known bug is the right behavior, marked as failing; the rest are guards

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { directions, search, sheet } from "../support/app.mts"
import { expectFramed, mapReady, sheetOf } from "../support/camera.mts"
import { hasTiles, named, patternOf } from "../support/data.mts"
import type { FeedData } from "../../../src/transit/feed.mts"
import type { Model } from "../../../src/transit/models/model.mts"
import { addDays, localDay } from "../../../src/shared/time.mts"
import { type Bus, EAST, HALL, MIDWAY, NORTH, SOUTH, advance, feedOf, lines, openAt, planTrip, routeFeed, routePlaces, routeUmo, todayAt } from "./trip.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

/** A stop's rows, a route each */
const rows = (page: Page) =>
  sheetOf(page).getByRole("list").first().getByRole("listitem").filter({ hasText: /^T[A-Z]/ })

/** The 10:00 from North to South, which at 9:47 is still to start */
const TEN = "TA-0_T13"

test.describe("a stop's page", () => {
  test("[BUS-01] each time on a stop's row is under its own trip's headsign, so a route's two ways aren't told as one", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47), `/map/stop/${MIDWAY.id}`)
    await expect(sheet(page).heading).toHaveText(MIDWAY.name)
    // TA leaves Midway each way at the same minutes: south from North, and north from South
    await expect(rows(page).filter({ hasText: "TA" }).first()).toContainText(/17 min/)
    for (const headsign of ["To Southgate Test Stop", "To Northgate Test Stop"])
      await expect(sheetOf(page).getByText(headsign, { exact: true })).toBeVisible()
  })

  test("a stop's rows are its routes' ways, soonest first, each with its next three times, in minutes while soon, and none for a trip's last stop", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 44), `/map/stop/${EAST.id}`)
    await expect(sheet(page).heading).toHaveText(EAST.name)
    // TE back to Near at :45 and :15, and TB each way at :57, :17, :37; nothing leaves East on TE's way out, which
    // ends there
    await expect(rows(page)).toHaveText([
      /^TE.*To Nearby Test Stop.*1 min.*10:15 AM.*10:45 AM/,
      /^TB.*To Southgate Test Stop.*13 min.*10:17 AM.*10:37 AM/,
      /^TB.*To Northgate Test Stop.*13 min.*10:17 AM.*10:37 AM/
    ])
  })

  /**
   * The build's model, and how often a route's buses come, as weeks of watching it would have found: every 8
   * minutes, at any hour
   */
  const modelWith = (route: string): Model => {
    const model = named<Model>("model")!
    return { ...model, headways: { ...model.headways, [route]: Array.from({ length: 48 }, () => [40, 40 * 480, 40 * (480 ** 2 + 60 ** 2)] as [number, number, number]) } }
  }

  /** TH, which runs by headway between North and South, its last buses at 11 PM */
  const headway = () =>
    feedOf([
      { route: "TH", stops: [NORTH, MIDWAY, SOUTH], first: 6, last: 23, every: 20, isTimed: false },
      { route: "TH", stops: [SOUTH, MIDWAY, NORTH], first: 6, last: 23, every: 20, isTimed: false }
    ])

  test("a route that runs by headway with no bus followed says how often its buses come, each way", async ({ page, fixture }) => {
    test.skip(!named("model"), "the build has no model")
    await page.route(patternOf("model"), route => route.fulfill({ json: modelWith("TH") }))
    await openAt(page, fixture, todayAt(9, 47), `/map/stop/${MIDWAY.id}`, headway())
    await expect(rows(page)).toHaveText([/Every 8 min, half the time within \d min/, /Every 8 min, half the time within \d min/])
  })

  test("[BUS-04] with the last bus of the night all that's left, the row gives its time, not how often buses come", async ({ page, fixture }) => {
    test.skip(!named("model"), "the build has no model")
    await page.route(patternOf("model"), route => route.fulfill({ json: modelWith("TH") }))
    // The last buses leave Midway at 11:04 PM, one each way, a row each
    await openAt(page, fixture, todayAt(22, 50), `/map/stop/${MIDWAY.id}`, headway())
    await expect(sheet(page).heading).toHaveText(MIDWAY.name)
    await expect(rows(page)).toHaveCount(2)
    for (const row of await rows(page).all()) {
      await expect(row).toContainText("11:04")
      await expect(row).not.toContainText("Every")
    }
  })

  test("[BUS-07] a stop's row with a bus on its way opens that bus's page", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47), `/map/stop/${NORTH.id}`, lines(), [{ id: "B1", trip: TEN }])
    const row = rows(page).filter({ hasText: "TA" }).first()
    await expect(row.getByTitle("Live")).toBeVisible()
    await row.getByRole("button").or(row.getByRole("link")).first().click({ timeout: 5_000 })
    await expect(page).toHaveURL(`${fixture.origin}/map/bus/B1`)
  })

  test("[BUS-05] with Umo out of reach, a stop's page says its times are the schedule's, and nothing of live", async ({ page, fixture }) => {
    await page.clock.install({ time: todayAt(9, 47) })
    await routeFeed(page, lines())
    const umo = await routeUmo(page, lines())
    umo.status = 500
    await open(page, fixture.origin)
    await expect(sheetOf(page).getByRole("button", { name: /Buses.*Live updates unavailable/ })).toBeVisible()
    await search(page).type(MIDWAY.name)
    await search(page).pick(MIDWAY.name)
    await expect(sheet(page).heading).toHaveText(MIDWAY.name)
    await expect(rows(page).first()).toBeVisible()
    // Of what's in sight, the stop's own word, as the home's Buses row, under this page, says live updates are unavailable already
    await expect(sheetOf(page).getByText("Live updates unavailable · times from the schedule").filter({ visible: true })).toBeVisible()
    await expect(sheetOf(page).getByText("Live from the bus").filter({ visible: true })).toHaveCount(0)
  })

  test("[BUS-08] past the timetable's last day, a stop's page says the timetable has run out, not that no buses run", async ({ page, fixture }) => {
    const yesterday = addDays(localDay(Date.now()), -1)
    const ended: FeedData = { ...lines(), end: yesterday, services: { Daily: { days: 127, start: "2000-01-01", end: yesterday, added: [], removed: [] } } }
    await routeFeed(page, ended)
    await routeUmo(page, ended)
    await open(page, fixture.origin, `/map/stop/${MIDWAY.id}`)
    await expect(sheet(page).heading).toHaveText(MIDWAY.name)
    await expect(sheetOf(page).getByText(/No buses|timetable/i).filter({ visible: true })).not.toHaveCount(0)
    await expect(sheetOf(page).getByText(/timetable/i).filter({ visible: true })).not.toHaveCount(0)
    await expect(sheetOf(page).getByText("in the next few hours").filter({ visible: true })).toHaveCount(0)
  })

  test("[BUS-12] a stop's page marks its stop on the map by name", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await openAt(page, fixture, todayAt(9, 47), `/map/stop/${MIDWAY.id}`)
    await expect(sheet(page).heading).toHaveText(MIDWAY.name)
    await mapReady(page)
    await expectFramed(page, [MIDWAY.lon, MIDWAY.lat])
    await expectFramed(page, "focus", { timeout: 5_000 })
  })
})

test.describe("a bus's page", () => {
  /** TL, a loop from North round by Midway, South and East back to North, every half hour */
  const loop = () =>
    feedOf([{ route: "TL", stops: [NORTH, MIDWAY, SOUTH, EAST, NORTH], first: 6, last: 23, every: 30 }])

  /** The stops a bus's page lists as still to come, in order */
  const ahead = (page: Page) =>
    sheetOf(page).getByRole("list").getByRole("listitem").getByRole("button")

  test("a bus's page lists its stops still to come, in order, soonest first", async ({ page, fixture }) => {
    // The 9:30 loop: Midway at 9:34, South at 9:38, East at 9:42, and back at North at 9:46
    await openAt(page, fixture, todayAt(9, 39), "/map/bus/L1", loop(), [{ id: "L1", trip: "TL-0_T08" }])
    await expect(sheet(page).heading).toHaveText("Test TL Line")
    await expect(ahead(page)).toHaveText([EAST.name, NORTH.name])
  })

  test("[BUS-03] a loop bus's page lists only the stops after where it is, though Umo predicts its next pass of those behind it", async ({ page, fixture }) => {
    const umo = await openAt(page, fixture, todayAt(9, 39), "/map/bus/L1", loop(), [{ id: "L1", trip: "TL-0_T08" }])
    // Umo, chaining on, has the bus at Midway again in twenty minutes, under the trip it's on now
    umo.also = at => [{ route: { id: "TL" }, stop: { id: MIDWAY.id }, values: [{ timestamp: at + 20 * 60_000, vehicleId: "L1", tripId: "TL-0_T08", affectedByLayover: false }] }]
    await expect(sheet(page).heading).toHaveText("Test TL Line")
    await expect(ahead(page).filter({ hasText: EAST.name })).toBeVisible()
    // The next ask for predictions, half a minute on
    await advance(page, 45_000)
    await expect(ahead(page).last()).toHaveText(NORTH.name)
    await expect(ahead(page)).toHaveText([EAST.name, NORTH.name])
  })

  test("[BUS-10] a bus that isn't reporting has one plain line, with no word of Umo", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47), "/map/bus/NOPE")
    await expect(sheet(page).heading).toHaveText("A bus")
    await expect(sheetOf(page).getByText("This bus stopped reporting.")).toBeVisible()
    await expect(sheetOf(page).getByText(/Umo/).filter({ visible: true })).toHaveCount(0)
  })
})

test.describe("the routes", () => {
  /** A route's row in the list, by its name */
  const routeRow = (page: Page, route: string) =>
    sheetOf(page).getByRole("list", { name: "Routes" }).getByRole("listitem").filter({ hasText: `Test ${route} Line` })

  test("[G-48] each route counts its buses that reported in the last three minutes, and one with none out says so", async ({ page, fixture }) => {
    const buses: Bus[] = [{ id: "B1", trip: TEN }, { id: "B2", trip: "TA-1_T13" }, { id: "B3", trip: "TB-2_T12" }, { id: "B4", trip: "TB-3_T12", ago: 200 }]
    await openAt(page, fixture, todayAt(9, 47), "/map/buses", lines(), buses)
    await expect(sheet(page).heading).toHaveText("Buses")
    await expect(routeRow(page, "TA")).toContainText("2 live")
    await expect(routeRow(page, "TB")).toContainText("1 live")
    await expect(routeRow(page, "TC")).toContainText("None out now")
    await expect(sheetOf(page)).toContainText("3 buses live")
  })

  test("[BUS-06] with Umo out of reach, no running route is said to have none out", async ({ page, fixture }) => {
    const umo = await openAt(page, fixture, todayAt(9, 47), "/map/buses", lines(), [{ id: "B1", trip: TEN }])
    await expect(routeRow(page, "TA")).toContainText("1 live")
    umo.status = 500
    // Long enough for the bus last heard of to be given up on
    await advance(page, 240_000)
    await expect(sheetOf(page)).toContainText("Live updates unavailable")
    await expect(routeRow(page, "TA")).not.toContainText("1 live")
    await expect(sheetOf(page).getByRole("list", { name: "Routes" })).not.toContainText("None out now")
  })

  test("[G-21] Umo taking too long is given up on at 15 seconds, the home says live updates are unavailable, and its next answer brings them back", async ({ page, fixture }) => {
    // The clock still from the start, so the 15 seconds are the page's own, however long a busy machine takes to load it
    await page.clock.install({ time: todayAt(9, 47) })
    await page.clock.pauseAt(todayAt(9, 47) + 1_000)
    await routeFeed(page, lines())
    const umo = await routeUmo(page, lines())
    umo.isStalled = true
    await open(page, fixture.origin)
    await expect.poll(() => umo.asks).toBe(1)
    await expect(sheetOf(page)).toContainText("Connecting…")
    await advance(page, 14_000)
    await expect(sheetOf(page)).toContainText("Connecting…")
    await advance(page, 2_000)
    await expect(sheetOf(page)).toContainText("Live updates unavailable")
    await umo.release()
    await advance(page, 6_000)
    await expect(sheetOf(page)).toContainText("0 buses live")
  })

  test("[BUS-13] refused by Umo and told to wait a minute, the page asks it again far less often than every 5 seconds", async ({ page, fixture }) => {
    await page.clock.install({ time: todayAt(9, 47) })
    await routeFeed(page, lines())
    const umo = await routeUmo(page, lines())
    umo.status = 429
    umo.headers = { "retry-after": "60" }
    await open(page, fixture.origin)
    await expect(sheetOf(page)).toContainText("Live updates unavailable")
    // Two minutes, in steps of the poll's 5 seconds, each of which fires a timer that's due once
    for (let step = 0; step < 24; step++) {
      await page.clock.fastForward(5_000)
      // A turn of the page's own, so an ask made is answered before the next step
      await page.evaluate(() => 0)
    }
    expect(umo.asks).toBeGreaterThan(1)
    expect(umo.asks).toBeLessThan(8)
  })
})

test("[BUS-11] a stop where the bus only lets people off is named without the timetable's Arrivals Only", async ({ page, fixture }) => {
  // South as the timetable names a stop nobody boards at, which only TA's way south serves
  const feed = feedOf([{ route: "TA", stops: [NORTH, MIDWAY, SOUTH], first: 6, last: 23, every: 20 }])
  const named: FeedData = { ...feed, stops: feed.stops.map(stop => stop.id === SOUTH.id ? { ...stop, name: `${stop.name} Arrivals Only` } : stop) }
  await routePlaces(page)
  await openAt(page, fixture, todayAt(9, 47), "/map/directions", named)
  await planTrip(page, NORTH, HALL)
  const ride = directions(page).steps.filter({ hasText: "Get off at" })
  await expect(ride.getByRole("button").last()).toHaveText(/^Southgate Test Stop/)
  await expect(ride).not.toContainText("Arrivals Only")
})
