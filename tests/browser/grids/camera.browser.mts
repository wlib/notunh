// The camera over every kind of thing with a spot on the map (support/data.mts' `grid`), on a phone with the sheet at
// each of its detents and on a desktop beside its side panel, which has none: the thing's spot is framed in the part
// of the map the panel leaves in sight. And a trip, at each detent and on a desktop. A page opens at half, so a row at
// lowered or tall is the page left there by a drag once the camera's done opening it, which frames it anew in the map
// the sheet leaves in sight, all but a band at tall.
//
// A row loads its page once. The things' rows at half and on a desktop are the default tier, and their lowered and tall
// rows are @slow, as the trip's rows have every detent in the default tier. Everything here needs the map's tiles, so
// skips in a build without them

import type { Page } from "@playwright/test"
import { type Fixture, open } from "../fixture.mts"
import { desktop, expect, phone, test } from "../support/contexts.mts"
import { directions, sheet } from "../support/app.mts"
import { expectFramed, mapReady } from "../support/camera.mts"
import { type Kind, type Thing, grid, hasTiles, lacking } from "../support/data.mts"
import { DETENTS, type Detent } from "../../../src/map/detents.mts"
import { NORTH, SOUTH, lines, planTrip, routeFeed, routeUmo, todayAt } from "../flows/trip.support.mts"

/** Every example with a spot on the map, and the kinds of those with none */
const spotted = grid.filter(thing => thing.at)
const unspotted = [...new Set(grid.filter(thing => !thing.at).map(({ kind }) => kind))]

const titleOf = ({ kind, isOdd }: Thing) =>
  `${isOdd ? "an odd" : "an ordinary"} ${kind}`

/** Skips a row the build can't draw, or whose page isn't the map's */
const skipUndrawn = ({ kind, path }: Thing) => {
  test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
  test.skip(!path.startsWith("/map/"), `a ${kind}'s page, ${path}, is a page of its own, with no map`)
}

/** Opens a thing's page and waits for its spot to be framed, as it opens */
const openFramed = async (page: Page, fixture: Fixture, { name, path, at }: Thing) => {
  await page.clock.install()
  await open(page, fixture.origin, path)
  await mapReady(page)
  await expect(sheet(page).heading).toContainText(name)
  await expectFramed(page, at!)
}

/** Takes the sheet to a detent once the camera's done with the page, a while after it opens, as a person would */
const leaveAt = async (page: Page, detent: Detent) => {
  if (detent === "half")
    return
  await page.clock.fastForward(1_500)
  await sheet(page).setDetent(detent)
}

/** Opens Directions at a time of today and plans a trip on the spec's timetable, which is framed as it's drawn */
const openTrip = async (page: Page, fixture: Fixture) => {
  await page.clock.install({ time: todayAt(9, 47) })
  await routeFeed(page, lines())
  await routeUmo(page, lines())
  await open(page, fixture.origin, "/map/directions")
  await mapReady(page)
  await planTrip(page, NORTH, SOUTH)
  await expect(directions(page).itineraries.first()).toBeVisible()
  await expectFramed(page, "trip")
}

for (const kind of [...lacking, ...unspotted] as Kind[])
  test(`a ${kind}'s spot is framed`, () => {
    test.skip(true, lacking.includes(kind) ? `the build has no ${kind}` : `a ${kind} has no spot on the map`)
  })

test.describe("on a phone", () => {
  test.use({ ...phone, serviceWorkers: "block" })

  for (const thing of spotted)
    for (const detent of DETENTS)
      test(`${titleOf(thing)}'s spot is framed with the sheet at ${detent}${detent === "half" ? "" : " @slow"}`, async ({ page, fixture }) => {
        skipUndrawn(thing)
        await openFramed(page, fixture, thing)
        await leaveAt(page, detent)
        await expectFramed(page, thing.at!)
      })

  for (const detent of DETENTS)
    test(`a trip is framed with the sheet at ${detent}`, async ({ page, fixture }) => {
      test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
      await openTrip(page, fixture)
      await leaveAt(page, detent)
      await expectFramed(page, "trip")
    })
})

test.describe("on a desktop", () => {
  test.use({ ...desktop, serviceWorkers: "block" })

  for (const thing of spotted)
    test(`${titleOf(thing)}'s spot is framed beside the side panel`, async ({ page, fixture }) => {
      skipUndrawn(thing)
      await openFramed(page, fixture, thing)
      expect(await sheet(page).detent()).toBeUndefined()
    })

  test("a trip is framed beside the side panel", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await openTrip(page, fixture)
  })
})
