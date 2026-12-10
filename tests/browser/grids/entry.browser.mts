// Every way into a thing's page, for an ordinary one of every kind the build has: by its link, cold, where the
// address is the page shown, a reload keeps it, and Back says Map and goes there, never off the site; from search,
// where Back says Search and returns to it as typed; and by a tap on the map, where the kind has a mark of its own on
// it and the build has tiles. A kind the build lacks is skipped, saying so; a known bug marks its row by its id

import { open } from "../fixture.mts"
import { search, sheet, thing } from "../support/app.mts"
import { mapReady, measure, settled } from "../support/camera.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { type Kind, grid, hasTiles, lacking, named, routeEvents, routeRooms, titleOf } from "../support/data.mts"
import type { EventsData } from "../../../src/social/event.mts"
import { laundryRoom } from "../flows/map.support.mts"
import { PLACES, found } from "../flows/srch.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

const events = named<EventsData>("events")?.events
/**
 * An ordinary one of each kind, as the app links it: a laundry hall at its room's page, under the room's name, as its
 * building's name may be longer ("Christensen Hall", whose room is "Christensen"), or none where no room is the building's
 */
const ordinary = grid
  .filter(({ isOdd }) => !isOdd)
  .flatMap(thing => thing.kind !== "laundry" ? [thing] : [laundryRoom(thing.name)].flatMap(room => room ? [{ ...thing, ...room }] : []))

/**
 * How each kind is found by search, where it is: the group its row is in, PLACES for the places the map knows, and
 * the known bug of Back from it, where there's one; or why it isn't
 */
const FOUND: Record<Kind, { group: string | RegExp, back?: string } | { not: string }> = {
  place:   { group: PLACES },
  stop:    { group: PLACES },
  area:    { group: "Parking" },
  room:    { group: /^Rooms/ },
  laundry: { not: "a laundry hall is found as its building, whose page has its laundry's line" },
  dining:  { group: PLACES },
  chapter: { group: PLACES },
  profile: { group: PLACES },
  program: { group: "Programs" },
  course:  { not: "a course has no row of its own in search, whose sections lead to it" },
  section: { group: "Sections" },
  event:   { group: "Events" }
}

/** The kinds a tap on the map opens, by a mark or an outline of their own, and the known bug of the tap, where there's one */
const TAPPED: Partial<Record<Kind, string | undefined>> = {
  place:   undefined,
  stop:    undefined,
  area:    undefined,
  dining:  undefined,
  chapter: undefined,
  profile: undefined
}

/**
 * Where a page found by search may be: its own address, but a room's, which search names by its building's whole
 * name ("Kingsbury Hall N121" for "Kingsbury N121"), and a section's or an event's, whose namesakes, another term's
 * section or another day's session, may be found first, at any address of their kind
 */
const foundAt = (kind: Kind, origin: string, path: string) =>
  ["room", "section", "event"].includes(kind) ? new RegExp(`^${origin}/map/${kind}/`) : origin + path

for (const kind of lacking)
  test(`a ${kind} is opened by its link, from search, and by a tap, and Back goes where it says`, () => {
    test.skip(true, `the build has no ${kind}`)
  })

for (const { name } of grid.filter(thing => thing.kind === "laundry" && !thing.isOdd && !laundryRoom(thing.name)))
  test("a laundry is opened by its link, and Back goes where it says", () => {
    test.skip(true, `the laundry's list has no room in ${name}`)
  })

for (const { kind, name, path } of ordinary) {
  test.describe(`a ${kind}`, () => {
    test.beforeEach(async ({ page }) => {
      await routeEvents(page, Date.now(), events)
      await routeRooms(page)
    })

    test("opened cold by its link, is the page its address names, after a reload too, and Back goes to the map", async ({ persistentContext, fixture }) => {
      // Loaded twice, so in a context that keeps what the first load wrote, as a phone does
      const page = persistentContext.pages()[0]
      await routeEvents(page, Date.now(), events)
      await routeRooms(page)
      // The laundry's page is headed by the app's name, with the hall's heading under it
      const heading = path.startsWith("/map/") ? thing(page).heading : page.getByRole("heading", { name })
      await open(page, fixture.origin, path)
      await expect(heading).toContainText(titleOf(kind, name))
      await expect(page).toHaveURL(fixture.origin + path)
      await page.reload()
      await expect(heading).toContainText(titleOf(kind, name))
      await expect(page).toHaveURL(fixture.origin + path)
      if (path.startsWith("/map/")) {
        await expect(sheet(page).back).toHaveAccessibleName("Back to Map")
        await sheet(page).back.click()
        await expect(page).toHaveURL(`${fixture.origin}/map/`)
        await expect(search(page).field).toBeVisible()
      }
    })

    const how = FOUND[kind]
    const back = "back" in how ? how.back : undefined
    test(`${back ? `[${back}] ` : ""}found by search, opens its page, and Back says Search and returns to it as typed`, async ({ page, fixture }) => {
      test.fail(back !== undefined, back)
      test.skip("not" in how, "not" in how ? how.not : "")
      const { group } = how as { group: string | RegExp }
      const typed = name.toLowerCase()
      const { rows, groupOf, open: tap } = found(page)
      await open(page, fixture.origin)
      await search(page).type(typed)
      // Its row in its own group, as a place of the same name may be drawn above it
      const named = rows.filter({ hasText: titleOf(kind, name) })
      await expect(named.first()).toBeVisible()
      const groups = await Promise.all((await named.all()).map(row => groupOf(row)))
      const at = groups.findIndex(label => typeof group === "string" ? label === group : group.test(label))
      expect(groups, `the groups of the rows that name it`).toContainEqual(expect.stringMatching(group))
      await tap(named.nth(at))
      await expect(page).toHaveURL(foundAt(kind, fixture.origin, path))
      await expect(thing(page).heading).toContainText(titleOf(kind, name))
      await expect(sheet(page).back).toHaveAccessibleName("Back to Search")
      await page.goBack()
      await expect(page).toHaveURL(`${fixture.origin}/map/`)
      await expect(search(page).field).toHaveValue(typed, { timeout: 3000 })
    })

    if (kind in TAPPED) {
      const known = TAPPED[kind]
      test(`${known ? `[${known}] ` : ""}tapped on the map, opens its page`, async ({ page, fixture }) => {
        test.fail(known !== undefined, known)
        test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
        const { at } = grid.find(thing => thing.path === path)!
        test.skip(!at, `the build doesn't say where this ${kind} is`)
        await open(page, fixture.origin)
        await mapReady(page)
        await sheet(page).setDetent("lowered")
        await settled(page)
        const spot = await measure(page, at!)
        test.skip(spot.outBy !== undefined && spot.outBy > 0, `this ${kind} is out of sight on the map as it opens`)
        await page.mouse.click(...spot.at!)
        await expect(page).not.toHaveURL(`${fixture.origin}/map/`)
        await expect(page).toHaveURL(fixture.origin + path, { timeout: 3000 })
      })
    }
  })
}
