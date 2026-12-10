// From search to a way there, for every kind of thing (support/data.mts' `grid`), on a phone at Thompson Hall: its
// name typed in the home's search, the first result of that name opened, its page headed by it, and Directions
// pressed, which goes to Directions with To filled and a way there, by bus or on foot. A kind whose page offers no
// Directions is skipped with the reason, as is a kind the build lacks. A row with a known bug is marked with its id.
//
// The build's own timetable and the device's own clock, as nothing here waits on a time: a way there is any way, and a
// walk is always one from Thompson Hall to anywhere the build has a page for in Durham. The grid's events are moved to
// the hours ahead, as search finds no event that's over; one with no place has nowhere to go, and a club's session is
// found as the club. The build's first term is moved to now, as search finds rooms in a term under way. Each row is
// one load

import type { Page } from "@playwright/test"
import { expect, phone, test } from "../support/contexts.mts"
import { open } from "../fixture.mts"
import { directions, search, sheet, thing } from "../support/app.mts"
import { sheetOf } from "../support/camera.mts"
import { type Kind, type Thing, grid, hasTiles, lacking, named, routeEvents, routeTerm } from "../support/data.mts"
import type { EventsData } from "../../../src/social/event.mts"
import { seriesOf } from "../../../src/social/series.mts"

test.use({ ...phone, serviceWorkers: "block" })

/** The kinds whose page offers no Directions, and why */
const NO_DIRECTIONS: Partial<Record<Kind, string>> = {
  program: "a program's page is of its courses, with nowhere to go",
  course:  "a course's page is of its sections, each with its own rooms",
  section: "a section is found by its course's code, not its title, and its Directions are its room's, which the rooms' rows cover"
}

/** The kinds search suggests as places; the rest it finds in groups of their own */
const SUGGESTED: Kind[] = ["place", "stop", "laundry", "dining", "chapter", "profile"]

/**
 * The kinds search finds in one group by its label: parking areas, and events; a room is among the rooms to book, under
 * when they're free, or among the classrooms
 */
const GROUPS: Partial<Record<Kind, string>> = { area: "Parking", event: "Events" }

/** The grid's events, to be moved to the hours ahead */
const events = (named<EventsData>("events")?.events ?? []).filter(({ title }) => grid.some(({ kind, name }) => kind === "event" && name === title))

/** Directions on a page: "Directions", or on an event's, "Directions · leave 10:53 AM" */
const directionsOn = (page: Page) =>
  thing(page).directions.or(sheetOf(page).getByRole("button", { name: /^Directions · / })).first()

/** The known bug of a kind's rows, by its id in the ledger: none now */
const KNOWN: Partial<Record<Kind, string>> = {}

/** The kinds whose To is the thing's own name; the rest go to where they are, a building or a room in one */
const NAMED: Kind[] = ["place", "stop", "area", "dining", "chapter", "profile"]

/**
 * The name a row and a page show: the thing's own, but a room's, whose building search and its page name as the map
 * does, not as the timetable writes it ("Kingsbury Hall N121" for "Kingsbury N121"), so the room's number alone
 */
const shownAs = (kind: Kind, name: string) =>
  kind === "room" ? name.split(" ").at(-1)! : name

/**
 * What a person types for a thing: its name, but a room's without the timetable's punctuated words for its building,
 * which the map's name for it hasn't ("Paul College G59" for "Paul College Business&Econ G59")
 */
const typedFor = (kind: Kind, name: string) =>
  kind === "room" ? name.split(" ").filter(word => /^[\p{L}\p{N}]+$/u.test(word)).join(" ") : name

/**
 * The first of search's results naming a thing: a row with its name in its kind's group, or for a place of any kind,
 * the place suggested by its name
 */
const resultFor = (page: Page, kind: Kind, name: string) => {
  if (SUGGESTED.includes(kind))
    return search(page).option(name)
  const label = GROUPS[kind]
  const group = label ? search(page).group(label) : sheetOf(page).getByRole("region")
  return group.getByRole("button").or(group.getByRole("link")).filter({ hasText: shownAs(kind, name) }).first()
}

for (const kind of lacking)
  test(`a ${kind} found by search has Directions to it`, () => {
    test.skip(true, `the build has no ${kind}`)
  })

// A laundry room is found as the building it's in, whose page is the map's
for (const { kind, isOdd, name: own, at, building } of grid as Thing[]) {
  const name = building ?? own
  const known = KNOWN[kind]
  test(`${known ? `[${known}] ` : ""}${isOdd ? "an odd" : "an ordinary"} ${kind} found by search has Directions to it, with a way there`, async ({ page, fixture, browserName }) => {
    test.skip(kind in NO_DIRECTIONS, NO_DIRECTIONS[kind])
    test.skip(kind === "event" && !at, "this event has no place, so nowhere to go")
    test.skip(kind === "event" && events.some(event => event.title === name && seriesOf(event)), "this event is a session of a club's, which search finds as the club, under Clubs & activities")
    test.fail(known !== undefined, known)
    await routeEvents(page, Date.now(), events)
    await routeTerm(page, Date.now())
    await open(page, fixture.origin)
    await search(page).type(typedFor(kind, name))
    await resultFor(page, kind, name).click()
    await expect(sheet(page).heading).toContainText(shownAs(kind, name))
    await directionsOn(page).click()
    const { to, from, itineraries, walk } = directions(page)
    await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
    await expect(from).toHaveValue("Your location")
    if (NAMED.includes(kind))
      await expect(to).toHaveValue(name)
    else
      await expect(to).not.toHaveValue("")
    await expect(itineraries.first().or(walk).first()).toBeVisible()
  })
}
