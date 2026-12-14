// Directions on a phone, a page each, against a timetable of the spec's own that runs every day (trip.support.mts),
// the clock at a time of today, and Umo answered with no buses: the way chosen as time passes, walking when it leads
// or is all there is, a new destination, a time to be there by and the day it means, a link to a place, the page's
// heading, somewhere too far to walk, and your location refused or never found. Each known bug is the right
// behavior, marked as failing; the rest are guards

import type { Page } from "@playwright/test"
import { open, stubReminders } from "../fixture.mts"
import { expect, keptReminders, phone, skewClock, test } from "../support/contexts.mts"
import { directions, sheet, thing } from "../support/app.mts"
import { expectFramed, mapReady, measure, sheetOf } from "../support/camera.mts"
import { hasTiles, named, patternOf, things } from "../support/data.mts"
import type { Places } from "../../../src/places/buildings.mts"
import type { EventsData } from "../../../src/social/event.mts"
import { DAY, HOUR, TIME_ZONE } from "../../../src/shared/time.mts"
import { EAST, FAR, HALL, MIDWAY, NEAR, NORTH, SOUTH, WEST, advance, chooseEnd, lines, openAt, planTrip, routeFeed, routePlaces, routeUmo, todayAt } from "./trip.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

/** The way there whose steps are open, which is the one drawn on the map */
const drawn = (page: Page) =>
  sheetOf(page).getByRole("button", { expanded: true })

/** The ways there that ride a route, by its badge */
const waysBy = (page: Page, route: string) =>
  directions(page).itineraries.filter({ hasText: route })

/** How far down the screen something is */
const topOf = async (locator: ReturnType<Page["locator"]>) =>
  (await locator.boundingBox())!.y

/**
 * Your location as the browser has it, from before the page's code runs: refused, as the Permissions API says and an
 * ask finds; or allowed and never found, as a phone indoors with no fix
 */
const fakeLocation = (page: Page, kind: "denied" | "silent") =>
  page.addInitScript(kind => {
    navigator.permissions.query = async () => Object.assign(new EventTarget(), { state: kind === "denied" ? "denied" : "granted" }) as unknown as PermissionStatus
    navigator.geolocation.watchPosition = (_, error) => {
      if (kind === "denied")
        setTimeout(() => error?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: "" } as GeolocationPositionError))
      return 1
    }
    navigator.geolocation.clearWatch = () => {}
  }, kind)

test.describe("the way chosen", () => {
  test("a way chosen is the one whose steps are open and the one drawn, and it stays chosen while its bus can be caught", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47))
    await planTrip(page, NORTH, SOUTH)
    await expect(drawn(page)).toContainText("TA")
    await waysBy(page, "TB").first().click()
    await expect(drawn(page)).toHaveCount(1)
    await expect(drawn(page)).toContainText("TB")
    await expect(directions(page).steps.first()).toBeVisible()
    if (hasTiles) {
      // The map draws TB's way, the long way round by East, which TA's doesn't pass
      await mapReady(page)
      await expectFramed(page, "trip")
      await expect(async () => {
        const [{ box }, { at }] = [await measure(page, "trip"), await measure(page, [EAST.lon, EAST.lat])]
        expect(box && at && at[0] >= box.left - 2 && at[0] <= box.right + 2, "the trip drawn passes East").toBe(true)
      }).toPass({ timeout: 5_000 })
    }
    // Two minutes on, its 9:50 bus still to leave, it's still the one chosen
    await advance(page, 2 * 60_000)
    await expect(drawn(page)).toHaveCount(1)
    await expect(drawn(page)).toContainText("TB")
  })

  test("a way chosen is still the one chosen after a reload", async ({ persistentContext, fixture }) => {
    // A clock skewed, not faked, as a faked one starts over in WebKit's reloaded document; and storage kept, as a
    // phone's is
    await skewClock(persistentContext, todayAt(9, 47) - Date.now())
    const page = persistentContext.pages()[0] ?? await persistentContext.newPage()
    await routeFeed(page, lines())
    await routeUmo(page, lines())
    await open(page, fixture.origin, "/map/directions")
    await planTrip(page, NORTH, SOUTH)
    await expect(drawn(page)).toContainText("TA")
    await waysBy(page, "TB").first().click()
    await expect(drawn(page)).toContainText("TB")
    await page.reload()
    await expect(directions(page).to).toHaveValue(SOUTH.name)
    await expect(drawn(page)).toHaveCount(1)
    await expect(drawn(page)).toContainText("TB")
  })

  test("[G-25] a new destination chosen while Umo is slow to answer is the one the trip drawn goes to, framed", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await page.clock.install({ time: todayAt(9, 47) })
    await routeFeed(page, lines())
    const umo = await routeUmo(page, lines())
    umo.isStalled = true
    await open(page, fixture.origin, "/map/directions")
    await mapReady(page)
    await planTrip(page, NORTH, SOUTH)
    await chooseEnd(page, "to", EAST.name)
    await umo.release()
    await expect(waysBy(page, "TB").first()).toBeVisible()
    await expectFramed(page, "trip")
    await expectFramed(page, [EAST.lon, EAST.lat])
    await expect(async () => {
      const [{ box }, { at }] = [await measure(page, "trip"), await measure(page, [EAST.lon, EAST.lat])]
      expect(box && at && at[1] >= box.top - 2 && at[1] <= box.bottom + 2 && at[0] >= box.left - 2 && at[0] <= box.right + 2, "the trip drawn reaches East").toBe(true)
    }).toPass({ timeout: 5_000 })
  })

  test("[TRIP-01] a way chosen stays the one drawn as time passes, and once its bus has gone, no other way is drawn in its place unsaid", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47))
    await planTrip(page, NORTH, SOUTH)
    // The best way is drawn until another's chosen: TA at 10:00, over TB's long way round at 9:50
    await expect(drawn(page)).toContainText("TA")
    await waysBy(page, "TB").first().click()
    await expect(drawn(page)).toContainText("TB")
    await expect(drawn(page)).toContainText("9:49")
    // While its bus can still be caught, it stays
    await advance(page, 60_000)
    await expect(drawn(page)).toContainText("TB")
    // Its bus gone, the way's card is of its next bus
    await advance(page, 4 * 60_000)
    await expect(waysBy(page, "TB").first()).toContainText("10:09")
    await expect(async () => {
      const others = await drawn(page).filter({ hasNotText: "TB" }).count()
      const said   = await sheetOf(page).getByRole("status").count()
      expect(others === 0 || said > 0, "another way is drawn, and nothing says the one chosen has gone").toBe(true)
    }).toPass({ timeout: 5_000 })
  })

  test("[TRIP-04] a new destination forgets that walking was chosen, so the best way there is drawn", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47))
    await planTrip(page, NORTH, MIDWAY)
    await expect(drawn(page)).toHaveCount(1)
    await directions(page).walk.click()
    // Walking chosen, no bus's steps are open
    await expect(drawn(page)).toHaveCount(0)
    await chooseEnd(page, "to", FAR.name)
    await expect(waysBy(page, "TD").first()).toBeVisible()
    await expect(directions(page).walk).toHaveCount(0)
    await expect(drawn(page)).toHaveCount(1)
  })
})

test.describe("walking", () => {
  test("[TRIP-02] where walking leads the ways there, it's the way chosen, and no bus's steps are open", async ({ page, fixture }) => {
    // The next bus to West is 55 minutes off, and it's a 13-minute walk
    await openAt(page, fixture, todayAt(9, 35))
    await planTrip(page, MIDWAY, WEST)
    const { walk, itineraries } = directions(page)
    await expect(walk).toBeVisible()
    await expect(itineraries.first()).toBeVisible()
    expect(await topOf(walk)).toBeLessThan(await topOf(itineraries.first()))
    await expect(drawn(page)).toHaveCount(0)
  })

  test("[TRIP-02] with no bus at all, the walk is drawn on the map", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await openAt(page, fixture, todayAt(1))
    await planTrip(page, NORTH, MIDWAY)
    await expect(directions(page).walk).toBeVisible()
    await expect(directions(page).itineraries).toHaveCount(0)
    await mapReady(page)
    await expectFramed(page, "trip", { timeout: 5_000 })
  })

  test("[TRIP-17] the walk listed first reads Walk, not Or walk", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 35))
    await planTrip(page, MIDWAY, WEST)
    const { walk, itineraries } = directions(page)
    await expect(itineraries.first()).toBeVisible()
    expect(await topOf(walk)).toBeLessThan(await topOf(itineraries.first()))
    await expect(walk).toHaveText(/^\s*Walk /)
  })

  test("the walk listed after the buses reads Or walk, and alone, Walk", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47))
    await planTrip(page, NORTH, MIDWAY)
    const { walk, itineraries } = directions(page)
    await expect(itineraries.first()).toBeVisible()
    expect(await topOf(walk)).toBeGreaterThan(await topOf(itineraries.first()))
    await expect(walk).toHaveText(/^\s*Or walk /)
    // No bus is worth taking the two minutes' walk from Near
    await chooseEnd(page, "from", NEAR.name)
    await expect(itineraries).toHaveCount(0)
    await expect(walk).toHaveText(/^\s*Walk /)
  })

  test("[TRIP-16] a walk of a couple of minutes while buses run isn't told that no bus gets there", async ({ page, fixture }) => {
    await openAt(page, fixture, todayAt(9, 47))
    await planTrip(page, MIDWAY, NEAR)
    await expect(directions(page).walk).toHaveText(/Walk [1-4] min/)
    await expect(sheetOf(page)).not.toContainText("No bus gets there")
  })

  test("[TRIP-13] too far to walk with no bus for hours, the page names the next bus there, not a two-hour walk alone", async ({ page, fixture }) => {
    // The first bus from Far is at 6 AM
    await openAt(page, fixture, todayAt(1))
    await planTrip(page, FAR, NORTH)
    await expect(directions(page).walk).toHaveText(/Walk \d{3} min/)
    await expect(sheetOf(page)).toContainText("6:00 AM")
  })

  test("[TRIP-14] from a city away, no walk of thousands of minutes is offered", async ({ page, context, fixture }) => {
    // Boston, 100 km off
    await context.setGeolocation({ latitude: 42.3601, longitude: -71.0589 })
    await openAt(page, fixture, todayAt(9, 47))
    await expect(directions(page).from).toHaveValue("Your location")
    await chooseEnd(page, "to", NORTH.name)
    // Planned, once you're found: nothing runs from there
    await expect(sheetOf(page).getByText("No bus gets there")).toBeVisible()
    await expect(sheetOf(page)).not.toContainText(/[\d,]{4,} min/)
  })
})

test.describe("a time to be there by", () => {
  /** A day's name as a page would say it of the day after an instant: "Wed" */
  const dayAfter = (at: number) =>
    new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: TIME_ZONE }).format(at + DAY)

  test("[TRIP-07] a time earlier than now means tomorrow, and the page says which day", async ({ page, fixture }) => {
    const at = todayAt(9, 20)
    await openAt(page, fixture, at)
    await planTrip(page, NORTH, SOUTH)
    const { arriveBy, arriveAt, itineraries } = directions(page)
    await arriveBy.click()
    await arriveAt.fill("08:00")
    await expect(arriveBy).toHaveAttribute("aria-pressed", "true")
    await expect(arriveAt).toHaveValue("08:00")
    await expect(itineraries.first()).toContainText("Leave at")
    // Said with the time asked, or on the ways there: the home under this page says Tomorrow of its own list
    const says = sheetOf(page).getByRole("group", { name: "When" }).or(itineraries).filter({ hasText: new RegExp(`Tomorrow|\\b${dayAfter(at)}\\b`) })
    await expect(says).not.toHaveCount(0)
  })

  test("[TRIP-08] Directions offers leaving at a time, and a day for either, and plans for the day and time asked", async ({ page, fixture }) => {
    const at = todayAt(9, 47)
    await openAt(page, fixture, at)
    await planTrip(page, NORTH, SOUTH)
    const when = sheetOf(page).getByRole("group", { name: "When" })
    await expect(when.getByRole("button", { name: "Leave now" })).toBeVisible()
    await expect(when.getByRole("button", { name: "Arrive by" })).toBeVisible()
    await when.getByRole("button", { name: /^Leave at/ }).click()
    // The day after tomorrow at 2 PM: the first way there leaves then, and says which day
    const day = when.getByLabel(/day/i)
    await expect(day).toBeVisible()
    await day.selectOption({ index: 2 })
    const time = when.getByLabel("Leave at")
    await time.fill("14:00")
    await time.dispatchEvent("change")
    const { itineraries } = directions(page)
    await expect(itineraries.first()).toContainText(new RegExp(`Leave at ${dayAfter(at + DAY)} (2|3):\\d\\d\\sPM`))
  })

  test("[TRIP-06] for an event days away, the ways there are for its day, or the page says none is known, never tonight's buses unsaid", async ({ page, fixture }) => {
    const at = todayAt(9, 30)
    const start = todayAt(19) + 3 * DAY
    const events: EventsData = {
      fetched: at,
      events:  [{ id: "test:gathering", title: "Test Gathering", start, end: start + HOUR, place: HALL.name, where: "", source: "presence", url: "https://example.com/gathering" }],
      orgs:    [],
      games:   []
    }
    await routePlaces(page)
    await page.route(patternOf("events"), route => route.fulfill({ json: events }))
    await openAt(page, fixture, at, "/map/event/test:gathering")
    await expect(thing(page).heading).toHaveText("Test Gathering")
    // An event's Directions says when to leave for it, too
    await sheetOf(page).getByRole("button", { name: /^Directions/ }).click()
    const { to, arriveBy, arriveAt, itineraries } = directions(page)
    await expect(to).toHaveValue(HALL.name)
    await expect(arriveBy).toHaveAttribute("aria-pressed", "true")
    await expect(arriveAt).toHaveValue("19:00")
    // TA runs from beside Thompson Hall, where you are, to the hall's door every 20 minutes of every day
    await expect(itineraries.first().or(sheetOf(page).getByText(/gets there/)).first()).toBeVisible()
    await expect(async () => {
      const said     = await sheetOf(page).getByText(/Nothing gets there by|No bus gets there/).count()
      const arrivals = (await itineraries.allTextContents()).map(text => text.match(/arrives (?:\p{L}+ )?(\d+):(\d+)\s*(AM|PM)/u))
      // Within two hours before 7 PM, as a bus for the event would be
      const isForThen = arrivals.length > 0 && arrivals.every(found => found?.[3] === "PM" && (["5", "6"].includes(found[1]) || found[1] === "7" && found[2] === "00"))
      expect(said > 0 || isForThen, `the ways there arrive ${arrivals.map(found => found?.[0]).join(", ")}, and nothing says they aren't for the event's day`).toBe(true)
    }).toPass({ timeout: 5_000 })
  })
})

const leaveTomorrow = async (page: Page, fixture: Parameters<typeof openAt>[1]) => {
  await openAt(page, fixture, todayAt(9, 47))
  await planTrip(page, NORTH, SOUTH)
  const when = sheetOf(page).getByRole("group", { name: "When" })
  await when.getByRole("button", { name: "Leave at", exact: true }).click()
  await when.getByLabel("Day").selectOption({ index: 1 })
  const time = when.getByLabel("Leave at")
  await time.fill("14:00")
  await time.dispatchEvent("change")
}

const departure = (page: Page) =>
  sheetOf(page).getByRole("group", { name: "When" }).getByLabel("Leave at", { exact: true })

test("a shared Leave at trip keeps its scheduled departure", async ({ persistentContext, fixture }) => {
  const page = persistentContext.pages()[0]
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: async ({ url }: ShareData) => {
      document.documentElement.dataset.sharedTrip = url
    } })
  })
  await leaveTomorrow(page, fixture)
  await sheetOf(page).getByRole("button", { name: "Share", exact: true }).click()
  const shared = await page.locator("html").getAttribute("data-shared-trip")
  expect(shared).toBeTruthy()
  await page.goto(shared!)
  await expect(departure(page)).toHaveValue("14:00")
})

test.describe("reminders for a scheduled departure", () => {
  test.use({ serviceWorkers: "allow" })
  test("opening the notification keeps the Leave at time", async ({ page, context, fixture, browserName }) => {
    test.skip(browserName !== "chromium", "PushManager is stubbed in Chromium")
    await stubReminders(context)
    await leaveTomorrow(page, fixture)
    await sheetOf(page).getByRole("button", { name: "Remind me", exact: true }).click()
    await page.getByRole("dialog", { name: "Remind me" }).getByRole("button", { name: /^Remind me at / }).click()
    await expect.poll(async () => (await keptReminders(page)).length).toBe(1)
    const [reminder] = await keptReminders(page)
    await page.goto(fixture.origin + "/map/?" + new URLSearchParams({ reminder: reminder.id }))
    await expect(departure(page)).toHaveValue("14:00")
  })
})

test.describe("a link, and the page", () => {
  const place = things.place.ordinary

  test("[TRIP-09] a link to the map with a place's name to go to opens Directions there", async ({ page, fixture }) => {
    test.skip(!place, "the build has no building")
    await openAt(page, fixture, todayAt(9, 47), `/map/?${new URLSearchParams({ to: place!.name })}`)
    await expect(page).toHaveURL(url => !url.search)
    await expect(directions(page).to).toHaveValue(place!.name)
  })

  const building = named<Places>("places")?.buildings[0]

  test("[G-33] a link to the map with a dining hall's or a laundry building's id to go to opens Directions there, and the address drops it", async ({ page, fixture }) => {
    test.skip(!building, "the build has no dining hall or laundry building")
    await openAt(page, fixture, todayAt(9, 47), `/map/?to=${building!.id}`)
    await expect(directions(page).to).toHaveValue(building!.name)
    await expect(directions(page).from).toHaveValue("Your location")
    await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
  })

  test("[TRIP-11] Directions has a heading, as every page of the sheet has", async ({ page, fixture }) => {
    test.skip(!place, "the build has no building")
    await openAt(page, fixture, todayAt(9, 47), place!.path)
    await expect(sheet(page).heading).toHaveText(place!.name)
    await thing(page).directions.click()
    await expect(directions(page).to).toHaveValue(place!.name)
    await expect(sheet(page).back).toBeVisible()
    await expect(sheet(page).heading).toHaveCount(1)
  })
})

test.describe("your location", () => {
  const place = things.place.ordinary

  test("[TRIP-15] with your location refused, Directions opened from a place says so once, under an empty start", async ({ page, fixture }) => {
    test.skip(!place, "the build has no building")
    await fakeLocation(page, "denied")
    await openAt(page, fixture, todayAt(9, 47), place!.path)
    await thing(page).directions.click()
    await expect(directions(page).to).toHaveValue(place!.name)
    await expect(directions(page).from).toHaveValue("")
    await expect(sheetOf(page).getByText(/isn't allowed to see your location/)).toHaveCount(1)
  })

  test("[G-27] a location that never comes is given up on after 15 seconds, and the page says it took too long", async ({ page, fixture }) => {
    await fakeLocation(page, "silent")
    await openAt(page, fixture, todayAt(9, 47))
    await chooseEnd(page, "to", NORTH.name)
    await expect(sheetOf(page).getByText("Finding your location…")).toBeVisible()
    await advance(page, 14_000)
    await expect(sheetOf(page).getByText("Finding your location…")).toBeVisible()
    await advance(page, 2_000)
    await expect(sheetOf(page).getByText(/Finding your location took too long/)).toBeVisible()
  })
})
