// Parking as a driver meets it, on a phone, from the build's parking areas picked by what they are, on days made from
// today: an area's page says its stay and its verdict, and Directions from it plans a trip to the lot; a holiday
// opens a permit lot to all and frees the meters, UNH's own holidays among them; a lot picked for Directions' To is
// the destination; an area's link is its own however it's capitalized; a link's stay that makes no sense is said,
// never swapped for another in silence; a stay that fits says what comes next only where that's near its end; the
// default stay on the night the clocks go forward is two hours long; and a stay asked of the sheet goes with the
// area opened from it

import { open } from "../fixture.mts"
import type { CoursesIndex } from "../../../src/courses/course.mts"
import { type Day, HOUR, addDays, atClock } from "../../../src/shared/time.mts"
import { directions, search, thing } from "../support/app.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { named, things } from "../support/data.mts"
import { areaPath, areas, capitalized, localDay, parking, routeHolidays, springForward, stayQuery, thanksgiving, weekdayAfter, weekdayLot, weekdayMeters } from "./park.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

const today = localDay(Date.now())

/** The next weekday, at an hour of it, and the evening before it, when a driver plans it */
const weekday = weekdayAfter(today)
const at = (clock: string, day: Day = weekday) => atClock(day, clock)
const eveningBefore = new Date(at("18:00", addDays(weekday, -1)))

test("[PARK-01] Directions on a parking area's page plans a trip to the lot from where you are", async ({ page, fixture }) => {
  test.skip(!weekdayLot, "the build has no parking lot a route can start from")
  await routeHolidays(page)
  await open(page, fixture.origin, areaPath(weekdayLot!))
  await expect(parking(page).heading).toHaveText(weekdayLot!.name)
  await expect(parking(page).stay).toBeVisible()
  await thing(page).directions.click()
  // The lot's own page is left, for somewhere
  await expect(parking(page).stay).toBeHidden()
  await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
  await expect(directions(page).to).toHaveValue(weekdayLot!.name)
  await expect(directions(page).from).toHaveValue("Your location")
})

test("[G-05] on a UNH holiday a weekday permit lot is open to all and meters are free, and each says it's the holiday", async ({ persistentContext, fixture }) => {
  // More loads than one, which a throwaway WebKit context forgets your things between
  const page = persistentContext.pages()[0]
  test.skip(!weekdayLot || !weekdayMeters, "the build lacks a weekday permit lot or weekday meters")
  // Noon on a weekday, when the lot would want its permit and the meters their money
  await page.clock.setFixedTime(new Date(at("12:00")))
  await routeHolidays(page, [weekday])
  await open(page, fixture.origin, areaPath(weekdayLot!))
  const { heading, headline, facts } = parking(page)
  await expect(heading).toHaveText(weekdayLot!.name)
  await expect(headline).toHaveText("Fits")
  await expect(facts("Open to all: UNH holiday")).toBeVisible()
  await page.goto(fixture.origin + areaPath(weekdayMeters!))
  await expect(heading).toHaveText(weekdayMeters!.name)
  await expect(headline).toHaveText("Fits")
  await expect(facts("Free: UNH holiday")).toBeVisible()
})

test("on an ordinary weekday at noon the same lot wants its permit and the same meters their money", async ({ persistentContext, fixture }) => {
  // More loads than one, which a throwaway WebKit context forgets your things between
  const page = persistentContext.pages()[0]
  test.skip(!weekdayLot || !weekdayMeters, "the build lacks a weekday permit lot or weekday meters")
  await page.clock.setFixedTime(new Date(at("12:00")))
  await routeHolidays(page)
  await open(page, fixture.origin, areaPath(weekdayLot!))
  const { heading, headline, facts } = parking(page)
  await expect(heading).toHaveText(weekdayLot!.name)
  await expect(headline).toHaveText("Doesn't fit")
  await expect(facts("Permit required")).toBeVisible()
  await page.goto(fixture.origin + areaPath(weekdayMeters!))
  await expect(headline).toHaveText("Fits")
  await expect(facts(/^Pay /)).toBeVisible()
})

test("[PARK-02] Thanksgiving, the day after, and Christmas are UNH holidays to the build's own calendar: a permit lot is open to all", async ({ persistentContext, fixture }) => {
  // More loads than one, which a throwaway WebKit context forgets your things between
  const page = persistentContext.pages()[0]
  const calendar = named<CoursesIndex>("courses")?.calendar
  const fall = Object.entries(calendar?.terms ?? {}).find(([code, { start }]) => code.endsWith("10") && start)
  test.skip(!weekdayLot || !fall, "the build lacks a weekday permit lot or a fall term to have holidays in")
  const year = +fall![1].start!.slice(0, 4)
  const { heading, stay, headline, facts } = parking(page)
  // A holiday the build's calendar has says so here, at noon on a weekday, so the days below fail for lacking theirs
  const known = calendar!.holidays.find(day => new Date(`${day}T12:00:00Z`).getUTCDay() % 6 !== 0)
  test.skip(!known, "the build's calendar has no weekday holiday at all")
  await page.clock.setFixedTime(new Date(at("12:00", known!)))
  await open(page, fixture.origin, areaPath(weekdayLot!))
  await expect(heading).toHaveText(weekdayLot!.name)
  await expect(facts("Open to all: UNH holiday")).toBeVisible()
  for (const day of [thanksgiving(year), addDays(thanksgiving(year), 1), `${year}-12-25`] as Day[]) {
    await page.clock.setFixedTime(new Date(at("12:00", day)))
    await page.goto(fixture.origin + areaPath(weekdayLot!))
    await expect(stay).toBeVisible()
    await expect(headline, day).toHaveText("Fits")
    await expect(facts("Open to all: UNH holiday"), day).toBeVisible()
  }
})

test("[PARK-04] a lot picked from To's suggestions in Directions is the trip's destination", async ({ page, fixture }) => {
  test.skip(!weekdayLot, "the build has no parking lot a route can start from")
  await routeHolidays(page)
  await open(page, fixture.origin)
  const { open: openDirections, to } = directions(page)
  await openDirections.click()
  await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
  await to.fill(weekdayLot!.name)
  const row = search(page).group("Parking").getByRole("button", { name: weekdayLot!.name }).first()
  await expect(row).toBeVisible()
  await row.click()
  await expect(row).toBeHidden()
  await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
  await expect(to).toHaveValue(weekdayLot!.name)
})

test("[PARK-05] an area's link opens its page however its id is capitalized", async ({ persistentContext, fixture }) => {
  // More loads than one, which a throwaway WebKit context forgets your things between
  const page = persistentContext.pages()[0]
  test.skip(!capitalized, "the build has no parking area with a capital in its id")
  await routeHolidays(page)
  await open(page, fixture.origin, areaPath(capitalized!))
  const { heading, stay } = parking(page)
  await expect(heading).toHaveText(capitalized!.name)
  await expect(stay).toBeVisible()
  await page.goto(fixture.origin + areaPath(capitalized!).toLocaleLowerCase())
  // The areas have loaded, as the page has something to say of the link
  await expect(heading).toBeVisible()
  await expect(heading).toHaveText(capitalized!.name)
  await expect(stay).toBeVisible()
})

test("[PARK-06] a parking link whose leave is at or before its arrive, or whose times aren't times, says so or is rewritten to the stay shown", async ({ persistentContext, fixture }) => {
  // More loads than one, which a throwaway WebKit context forgets your things between
  const page = persistentContext.pages()[0]
  await page.clock.setFixedTime(eveningBefore)
  await routeHolidays(page)
  const { heading, change, arrive, leave, said } = parking(page)
  const asked = [stayQuery(at("16:00"), at("13:00")), stayQuery(at("16:00"), at("16:00")), "?arrive=tomorrow&leave=later"]
  await open(page, fixture.origin, `/map/parking${asked[0]}`)
  for (const query of asked) {
    await page.goto(`${fixture.origin}/map/parking${query}`)
    await expect(heading).toHaveText("Parking")
    await change.click()
    // What's shown instead is a stay from now, which is fine so long as it isn't shown as what the link asked
    await expect(arrive).toHaveValue(stayQuery(eveningBefore.getTime(), 0).slice("?arrive=".length, "?arrive=".length + 16))
    await expect(async () => {
      const link = new URL(page.url()).searchParams
      const isRewritten = [["arrive", arrive], ["leave", leave]] as const
      const matches = await Promise.all(isRewritten.map(async ([name, field]) => link.get(name) === null || link.get(name) === await field.inputValue()))
      expect(matches.every(Boolean) || await said.filter({ hasText: /stay|arrive|leave/i }).count() > 0, `${query} is shown as another stay with no word`).toBe(true)
    }).toPass({ timeout: 5_000 })
  }
})

test("[G-34] a stay asked of the sheet goes with the area opened from it, and a purpose parking doesn't know is a visit", async ({ page, fixture }) => {
  test.skip(!things.place.ordinary || !areas.length, "the build lacks a building or parking areas")
  await page.clock.setFixedTime(eveningBefore)
  await routeHolidays(page)
  const place = things.place.ordinary!
  const query = stayQuery(at("09:00"), at("11:30"))
  const { heading, change, arrive, leave, purpose, rows } = parking(page)
  await open(page, fixture.origin, `${place.path.replace("/map/place/", "/map/parking/")}${query}&for=nap`)
  await expect(heading).toHaveText(`Parking near ${place.name}`)
  await change.click()
  await expect(arrive).toHaveValue(query.slice(8, 24))
  await expect(leave).toHaveValue(query.slice(-16))
  await expect(purpose).toHaveValue("visit")
  await expect(rows.first()).toBeVisible()
  await rows.first().getByRole("button").click()
  await expect(page).toHaveURL(new RegExp(`/map/area/[^?]+\\${query}&for=visit$`))
  await expect(parking(page).stay).toContainText("9:00 – 11:30 AM")
})

test("a stay that fits at weekday meters says what comes next where that's within the hour after it", async ({ page, fixture }) => {
  test.skip(!weekdayMeters, "the build has no meters that charge on weekdays alone")
  await page.clock.setFixedTime(eveningBefore)
  await routeHolidays(page)
  const [, until] = weekdayMeters!.zone!.paid[0].hours
  const end = at("00:00") + until * 60_000
  await open(page, fixture.origin, areaPath(weekdayMeters!, { from: end - 90 * 60_000, to: end - 30 * 60_000 }))
  const { heading, headline, facts } = parking(page)
  await expect(heading).toHaveText(weekdayMeters!.name)
  await expect(headline).toHaveText("Fits")
  await expect(facts(/^Pay /)).toContainText("then free from")
})

test("[PARK-07] a stay that fits at weekday meters in the morning doesn't say what changes hours after it ends", async ({ page, fixture }) => {
  test.skip(!weekdayMeters, "the build has no meters that charge on weekdays alone")
  await page.clock.setFixedTime(eveningBefore)
  await routeHolidays(page)
  const [from, until] = weekdayMeters!.zone!.paid[0].hours
  // An hour's stay from two hours into the paid hours, which run for hours more
  test.skip(until - from < 6 * 60, "the meters' paid hours are too short for a stay to end hours before them")
  const start = at("00:00") + (from + 120) * 60_000
  await open(page, fixture.origin, areaPath(weekdayMeters!, { from: start, to: start + HOUR }))
  const { heading, headline, facts } = parking(page)
  await expect(heading).toHaveText(weekdayMeters!.name)
  await expect(headline).toHaveText("Fits")
  await expect(facts(/^Pay /)).toBeVisible()
  await expect(facts(/^Pay /)).not.toContainText("then")
})

test("[G-04] the default stay on the night the clocks go forward is two hours on, an hour of them skipped: 1:59 to 4:59", async ({ persistentContext, fixture }) => {
  // More loads than one, which a throwaway WebKit context forgets your things between
  const page = persistentContext.pages()[0]
  test.skip(!weekdayLot, "the build has no parking lot to open")
  const night = springForward(today)
  await page.clock.setFixedTime(new Date(at("01:59", night)))
  await routeHolidays(page)
  await open(page, fixture.origin, areaPath(weekdayLot!))
  const { heading, stay } = parking(page)
  await expect(heading).toHaveText(weekdayLot!.name)
  await expect(stay).toContainText("1:59 – 4:59 AM")
  // And the sheet's own default is the same stay, in its fields
  await page.goto(`${fixture.origin}/map/parking`)
  await parking(page).change.click()
  await expect(parking(page).arrive).toHaveValue(`${night}T01:59`)
  await expect(parking(page).leave).toHaveValue(`${night}T04:59`)
})
