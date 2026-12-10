// The camera on a phone, a page each, against a timetable of the spec's own that runs every day (trip.support.mts)
// and a hall and a wood of its own beside the build's places: what a page frames against the part of the map the
// panel leaves in sight, as the sheet moves under it, as the trip drawn changes, for a place that's large, a bus, and
// a route, and as Back returns home; and the map's credits. And the wordmark in the panel's header, on a phone with a
// mouse and on a desktop. All but the wordmark's need the map's tiles, so skip in a build without them. Each known
// bug is the right behavior, marked as failing; the rest are guards

import type { Page } from "@playwright/test"
import { type Fixture, open } from "../fixture.mts"
import { desktop, expect, phone, test } from "../support/contexts.mts"
import { directions, search, sheet, thing } from "../support/app.mts"
import { expectFramed, mapReady, measure, settled, sheetOf } from "../support/camera.mts"
import { hasTiles } from "../support/data.mts"
import type { FeedData } from "../../../src/transit/feed.mts"
import type { GazetteerPlace } from "../../../src/places/gazetteer.mts"
import { urlOf } from "../../../src/map/link.mts"
import { type Bus, EAST, FAR, HALL, NORTH, SOUTH, WEST, feedOf, lines, openAt as openTimed, planTrip, todayAt } from "./trip.support.mts"

/** Skips a test that needs the map drawn, in a build that can't draw it */
const needsTiles = () =>
  test.skip(!hasTiles, "the build has no map tiles, so its map never loads")

/** A wood of the spec's own west of Thompson Hall, 1.5 km across, larger than any screen shows at zoom 16 */
const WOODS: GazetteerPlace = { name: "Westwood Test Forest", kind: "nature_reserve", at: [-70.9466, 43.1350], extent: [-70.9560, 43.1290, -70.9372, 43.1410] }

/** Opens a page of the map at a time of today, as the trips' specs do, with the spec's places, once its map is ready */
const openAt = async (page: Page, fixture: Fixture, at: number, path: string, feed: FeedData = lines(), buses: Bus[] = [], places = [HALL, WOODS]) => {
  await openTimed(page, fixture, at, path, feed, buses, places)
  await mapReady(page)
}

const HALL_PATH = urlOf({ kind: "place", name: HALL.name })

test.describe("on a phone", () => {
  test.use({ ...phone, serviceWorkers: "block" })

  test("[CAM-02] Directions opened from a lowered sheet frames the trip above the half the sheet rises to", async ({ page, fixture }) => {
    needsTiles()
    // TA leaves beside Thompson Hall, where you are, at 10:04 for the hall's door, sooner there than a walk
    await openAt(page, fixture, todayAt(9, 58), HALL_PATH)
    await expect(thing(page).heading).toHaveText(HALL.name)
    await expectFramed(page, "focus")
    await sheet(page).setDetent("lowered")
    await thing(page).directions.click()
    await expect(directions(page).to).toHaveValue(HALL.name)
    await expect(directions(page).itineraries.first()).toBeVisible()
    await expect.poll(sheet(page).detent).toBe("half")
    await expectFramed(page, "trip")
  })

  test("[CAM-03] a place framed at half is still framed, near the middle of the map in sight, once the sheet is lowered", async ({ page, fixture }) => {
    needsTiles()
    await openAt(page, fixture, todayAt(9, 47), HALL_PATH)
    await expect(thing(page).heading).toHaveText(HALL.name)
    await expectFramed(page, "focus", { center: 60 })
    // A while after it opened, as it would be by the time a person drags
    await page.clock.fastForward(1_500)
    await sheet(page).setDetent("lowered")
    await expectFramed(page, "focus", { center: 60 })
  })

  test("[CAM-04] a large place opens with all of it in sight, not its middle at zoom 16", async ({ page, fixture }) => {
    needsTiles()
    await openAt(page, fixture, todayAt(9, 47), urlOf({ kind: "place", name: WOODS.name }))
    await expect(thing(page).heading).toHaveText(WOODS.name)
    await expectFramed(page, WOODS.at)
    const [west, south, east, north] = WOODS.extent!
    for (const corner of [[west, south], [west, north], [east, south], [east, north]] as [number, number][])
      await expectFramed(page, corner, { timeout: 5_000 })
  })

  test("[CAM-05] a bus's page frames the bus, wherever it is", async ({ page, fixture }) => {
    needsTiles()
    // The 9:30 from North to Far, most of the way to Dover by 9:47
    await openAt(page, fixture, todayAt(9, 47), "/map/bus/B1", lines(), [{ id: "B1", trip: "TD-6_T08" }])
    await expect(sheet(page).heading).toHaveText("Test TD Line")
    await expect.poll(async () => (await measure(page, "buses")).box).toBeDefined()
    await expectFramed(page, "buses")
  })

  test("[CAM-05] a route picked on Buses is framed, from one end to the other", async ({ page, fixture }) => {
    needsTiles()
    await openAt(page, fixture, todayAt(9, 47), "/map/buses")
    await expect(sheet(page).heading).toHaveText("Buses")
    const picked = sheetOf(page).getByRole("list", { name: "Routes" }).getByRole("button", { name: /Test TD Line/ })
    await picked.click()
    await expect(picked).toHaveAttribute("aria-pressed", "true")
    await expectFramed(page, [NORTH.lon, NORTH.lat])
    await expectFramed(page, [FAR.lon, FAR.lat], { timeout: 5_000 })
  })

  test("[CAM-06] a trip drawn anew for a time to be there by is framed, though its ends are the same", async ({ page, fixture }) => {
    needsTiles()
    // TA runs from North to South by West in the morning, and TB the other way round, by East, in the afternoon
    const feed = feedOf([
      { route: "TA", stops: [NORTH, WEST, SOUTH], first: 6, last: 12, every: 20 },
      { route: "TA", stops: [SOUTH, WEST, NORTH], first: 6, last: 12, every: 20 },
      { route: "TB", stops: [NORTH, EAST, SOUTH], first: 12, last: 23, every: 20, leg: 7 },
      { route: "TB", stops: [SOUTH, EAST, NORTH], first: 12, last: 23, every: 20, leg: 7 }
    ])
    // The build's places alone, as a hall of the spec's at South's door would be suggested in the stop's place
    await openAt(page, fixture, todayAt(9, 47), "/map/directions", feed, [], [])
    await planTrip(page, NORTH, SOUTH)
    await expect(directions(page).itineraries.first()).toContainText("TA")
    await expectFramed(page, "trip")
    const { arriveBy, arriveAt, itineraries } = directions(page)
    await arriveBy.click()
    await arriveAt.fill("15:00")
    await expect(itineraries.first()).toContainText("TB")
    await expectFramed(page, [EAST.lon, EAST.lat])
  })

  test("[CAM-07] the map's credits are folded away as the map opens, and unfold when asked", async ({ page, fixture }) => {
    needsTiles()
    await openAt(page, fixture, todayAt(9, 47), "/map/")
    // MapLibre's toggle, a summary with a label and no role
    const toggle = page.getByLabel("Toggle attribution")
    await expect(toggle).toBeVisible()
    const credits = page.getByRole("link", { name: /OpenStreetMap/ })
    await expect(credits.first()).toBeHidden()
    await toggle.click()
    await expect(credits.first()).toBeVisible()
  })

  test("[CAM-09] Back to the home puts the camera back where it was before the place opened", async ({ page, fixture }) => {
    needsTiles()
    test.fail()
    await openAt(page, fixture, todayAt(9, 47), "/map/")
    await settled(page)
    const before = await measure(page, HALL.at)
    await search(page).type(HALL.name)
    await search(page).pick(HALL.name)
    await expect(thing(page).heading).toHaveText(HALL.name)
    await expectFramed(page, "focus")
    await sheet(page).back.click()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await expect(async () => {
      await settled(page)
      const after = await measure(page, HALL.at)
      expect(Math.abs(after.zoom - before.zoom), `zoom ${after.zoom.toFixed(2)}, ${before.zoom.toFixed(2)} before`).toBeLessThan(0.05)
      expect(Math.hypot(after.at![0] - before.at![0], after.at![1] - before.at![1]), "px the hall is from where it was").toBeLessThan(4)
    }).toPass({ timeout: 5_000 })
  })
})

/**
 * A mouse click on the app's name in the panel's header, which leads home: to the front door, which may send a
 * visitor of the map back to it
 */
const clickWordmark = async (page: Page, fixture: Fixture) => {
  await open(page, fixture.origin, "/map/")
  const wordmark = sheetOf(page).getByRole("link", { name: "notunh", exact: true })
  await expect(wordmark).toBeVisible()
  // Gone no further than asked for, so the page stays the map's
  await page.route(`${fixture.origin}/`, route => route.abort())
  const home = page.waitForRequest(request => request.isNavigationRequest() && new URL(request.url()).pathname === "/", { timeout: 5_000 })
  await wordmark.click()
  await home
}

test.describe("on a phone with a mouse", () => {
  test.use({ ...phone, hasTouch: false, serviceWorkers: "block" })

  // In both engines, as the sheet's header takes the pointer for a drag whatever the browser
  test("[CAM-08] a mouse click on the app's name in the sheet's header goes home", async ({ page, fixture }) => {
    await clickWordmark(page, fixture)
  })
})

test.describe("on a desktop", () => {
  test.use({ ...desktop, serviceWorkers: "block" })

  // The side panel is no sheet, so its header is no handle to drag
  test("a mouse click on the app's name in the side panel's header goes home", async ({ page, fixture }) => {
    await clickWordmark(page, fixture)
  })
})
