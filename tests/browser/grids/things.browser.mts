// Every kind of thing with a page, an ordinary and an odd one of each from the build's own data: opened by its link,
// its page is headed by its name and offers what a page of its kind offers, by role. A kind the build lacks is
// skipped, saying so. Events are the build's moved to now, so none is over, and a laundry hall's machines are answered
// here, as nothing reaches the Worker

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { thing } from "../support/app.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { type Kind, grid, lacking, named, routeEvents, routeRooms, titleOf } from "../support/data.mts"
import type { EventsData } from "../../../src/social/event.mts"
import { laundryRoom } from "../flows/map.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

const events = named<EventsData>("events")?.events

/** What a page of each kind offers, by the names of its buttons, in the order drawn */
const ACTIONS: Record<Kind, string[]> = {
  place:   ["Directions", "Share"],
  stop:    ["Directions", "Share"],
  area:    ["Directions", "Share"],
  room:    ["Directions", "Share"],
  laundry: [],
  dining:  ["Directions", "Share"],
  chapter: ["Directions", "Share"],
  profile: ["Directions", "Share"],
  program: [],
  course:  [],
  section: ["Save", "Share"],
  event:   ["Save", "Share"]
}

/**
 * What a page is headed by: the sheet's heading on the map, or on the laundry's page, which is headed by the app's
 * name, the hall's heading
 */
const headingOf = (page: Page, path: string, name: string) =>
  path.startsWith("/map/") ? thing(page).heading : page.getByRole("heading", { name })

for (const kind of lacking)
  test(`a ${kind}'s page opened by its link is headed by its name`, () => {
    test.skip(true, `the build has no ${kind}`)
  })

/**
 * The grid as the app links it: a laundry hall at its room's page, under the room's name, as its building's name may
 * be longer ("Christensen Hall", whose room is "Christensen"), or with no path where no room is the building's
 */
const linked = grid.map(thing => thing.kind === "laundry" ? { ...thing, ...laundryRoom(thing.name) ?? { path: "" } } : thing)

for (const { kind, isOdd, name, path } of linked)
  test(`${isOdd ? "an odd" : "an ordinary"} ${kind}'s page opened by its link is headed by its name, with ${ACTIONS[kind].length ? ACTIONS[kind].join(", ") : "nothing to do but read it"}`, async ({ page, fixture }) => {
    test.skip(!path, `the laundry's list has no room in ${name}`)
    await routeEvents(page, Date.now(), events)
    await routeRooms(page)
    await open(page, fixture.origin, path)
    await expect(headingOf(page, path, name)).toContainText(titleOf(kind, name))
    for (const action of ACTIONS[kind])
      await expect(page.getByRole("button", { name: new RegExp(`^${action}\\b`) }).first(), action).toBeVisible()
  })
