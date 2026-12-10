// Remind me, in Chromium with pushes stubbed as a phone has them (stubReminders in ../fixture.mts): when it's offered
// and when it's too soon to be; the sheet's own name; what each heads-up makes the time it pings, what the Worker is
// told of it and what it's never told, and the reminder in You, cancelled there; a set made offline, sent once the
// phone's back; a set the Worker refuses; a trip planned again only once the phone has moved; and a walk's minutes
// and leave time, the same on its card and in its sheet. The happy paths of each offer are ../remind.browser.mts's
// and ../push.browser.mts's, and the rules themselves tests/reminders/'s

import type { BrowserContext, Page } from "@playwright/test"
import { type Decided, type Sent as Proposed, decide } from "bruh/propose"
import * as v from "valibot"
import { type Fixture, open, stubReminders } from "../fixture.mts"
import { THOMPSON_HALL, expect, keptReminders as kept, phone, routed, test } from "../support/contexts.mts"
import { directions, sheet, you } from "../support/app.mts"
import { named, patternOf } from "../support/data.mts"
import { Gazetteer } from "../../../src/places/gazetteer.mts"
import { distance } from "../../../src/geo/projection.mts"
import { urlOf } from "../../../src/map/link.mts"
import { HEADS_UPS } from "../../../src/reminders/reminder.mts"
import type { Command, Watches } from "../../../src/reminders/watch.mts"
import type { Event } from "../../../src/social/event.mts"
import { HOUR, hhmm } from "../../../src/shared/time.mts"

test.use(phone)
test.skip(({ browserName }) => browserName !== "chromium", "Pushes are stubbed through Chromium's PushManager")

const here = { lat: THOMPSON_HALL.latitude, lon: THOMPSON_HALL.longitude }

/** The build's buildings, each with how far it is from where the phone stands, nearest first */
const buildings = v.parse(Gazetteer, named("gazetteer") ?? { places: [] }).places
  .filter(({ kind }) => kind === "building")
  .map(({ name, at: [lon, lat] }) => ({ name, meters: distance(here, { lat, lon }) }))
  .toSorted((a, b) => a.meters - b.meters)

/** A building a few minutes' walk off, and one a quarter of an hour's, by name */
const NEAR = buildings.find(({ meters }) => meters > 300)?.name
const FAR  = buildings.find(({ meters }) => meters > 900 && meters < 1500)?.name

/** An event at a place, starting some minutes from now, an hour long, and its page answered with it alone */
const eventIn = async (page: Page, minutes: number, place: string) => {
  const start = Date.now() + minutes * 60_000
  const event: Event = { id: "25live:1000002", title: "Career Night", start, end: start + HOUR, place, where: "Room 101", source: "25live", url: "https://example.org/career" }
  await routed(page, patternOf("events"), route => route.fulfill({ json: { fetched: Date.now(), events: [event], orgs: [], games: [] } }))
  return event
}

const remindMe = (page: Page) =>
  sheet(page).panel.getByRole("button", { name: "Remind me", exact: true })

/** Remind me once a reminder's set: its ping time, pressed */
const reminded = (page: Page) =>
  sheet(page).panel.getByRole("button", { name: / reminder$/ })

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Remind me" })

/** A time of day as a page says it, "12:44 PM", in minutes from midnight */
const minutesOf = (said: string) => {
  const [, hour, minute, half] = said.match(/(\d{1,2}):(\d\d)\s*([AP]M)/)!
  return (Number(hour) % 12 + (half === "PM" ? 12 : 0)) * 60 + Number(minute)
}

/** An event's page a few hours ahead at a place nearby, with the walk there known, and Remind me offered */
const offered = async (page: Page, fixture: Fixture, minutes = 180) => {
  const event = await eventIn(page, minutes, NEAR!)
  await open(page, fixture.origin, urlOf({ kind: "event", id: event.id }))
  await expect(sheet(page).heading).toHaveText(event.title)
  await expect(sheet(page).panel).toContainText(/min walk/)
  return event
}

test("the build has a building a few minutes' walk from where the phone stands, and one a quarter of an hour's", () => {
  expect([NEAR, FAR]).not.toContain(undefined)
})

test("an event a few hours off offers Remind me once the walk there is known", async ({ page, context, fixture }) => {
  await stubReminders(context)
  await offered(page, fixture)
  await expect(remindMe(page)).toBeVisible()
})

test.describe("before the phone knows where it is", () => {
  test.use({ geolocation: undefined })

  test("[REM-02] an event offered Remind me before the phone knew where it was is no longer offered it once the walk there makes it too soon", async ({ page, context, fixture }) => {
    await stubReminders(context)
    // Eight minutes off: more than a heads-up away by its start alone, and less once the walk is taken off
    const event = await eventIn(page, 8, NEAR!)
    await open(page, fixture.origin, urlOf({ kind: "event", id: event.id }))
    await expect(sheet(page).heading).toHaveText(event.title)
    await expect(remindMe(page)).toBeVisible()
    await expect(sheet(page).panel).not.toContainText(/min walk/)
    await context.setGeolocation(THOMPSON_HALL)
    await expect(sheet(page).panel).toContainText(/min walk/)
    await expect(remindMe(page)).toHaveCount(0)
  })
})

test("[REM-04] the sheet's heading is named Remind me alone", async ({ page, context, fixture }) => {
  await stubReminders(context)
  await offered(page, fixture)
  await remindMe(page).click()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByRole("button", { name: "Cancel", exact: true })).toBeVisible()
  await expect(dialog(page).getByRole("heading", { level: 2, name: "Remind me", exact: true })).toBeVisible()
})

test("[G-60] each heads-up pings that long before leaving, and the one set tells the Worker a time and a lead alone, is listed in You, and is cancelled there", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  const event = await offered(page, fixture)
  await remindMe(page).click()
  const set = dialog(page).getByRole("button", { name: /^Remind me at / })
  for (const headsUp of HEADS_UPS) {
    await dialog(page).getByRole("group", { name: "Heads-up" }).getByRole("button", { name: `${headsUp / 60} min`, exact: true }).click()
    await expect(dialog(page)).toContainText(`${headsUp / 60} min before you leave at`)
    const leave = minutesOf((await dialog(page).textContent())!.match(/before you leave at (\d{1,2}:\d\d\s*[AP]M)/)![1])
    // The button, and the time over it, are the heads-up before leaving
    expect((leave - minutesOf((await set.textContent())!) + 1440) % 1440).toBe(headsUp / 60)
  }
  await set.click()
  await expect(dialog(page)).toBeHidden()
  await expect(reminded(page)).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => sent.filter(({ name }) => name === "set")).toHaveLength(1)
  const [{ body }] = sent
  const [reminder] = await kept(page)
  const last = HEADS_UPS.at(-1)!
  expect(reminder).toMatchObject({ headsUp: last, visit: { arriveBy: event.start } })
  // The walk is taken off the event's start, and the Worker hears when, never what or where
  expect(reminder.start).toBeLessThan(event.start / 1000)
  expect(Object.keys(body!).toSorted()).toEqual(["subscription", "watch"])
  expect(body!.watch).toEqual({ at: reminder.start, lead: last })
  expect(JSON.stringify(sent)).not.toMatch(new RegExp(`${event.title}|${NEAR}|Room 101`))

  // In You, where × cancels it
  await sheet(page).back.click()
  await you(page).open.click()
  const row = you(page).list("Reminders").getByRole("listitem")
  await expect(row).toHaveCount(1)
  await expect(row).toContainText(NEAR!)
  await row.getByRole("button", { name: /^Cancel/ }).click()
  await expect(row).toHaveCount(0)
  await expect.poll(() => sent.filter(({ name }) => name === "cancel")).toHaveLength(1)
  expect(await kept(page)).toEqual([])
})

/** Whether the Worker's reminders can be reached, which a route decides, as one answers even a browser told it's offline */
const reachable = async (context: BrowserContext) => {
  const state = { isDown: false }
  await context.route("**/api/reminders", route => state.isDown ? route.abort("internetdisconnected") : route.fallback())
  return state
}

test("[G-61] a reminder set offline says it's not sent yet, and is sent once, as the phone comes back online", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  const worker = await reachable(context)
  await offered(page, fixture)
  await remindMe(page).click()
  await expect(dialog(page).getByRole("button", { name: /^Remind me at / })).toBeEnabled()
  worker.isDown = true
  await context.setOffline(true)
  await dialog(page).getByRole("button", { name: /^Remind me at / }).click()
  await expect(dialog(page)).toBeHidden()
  await reminded(page).click()
  await expect(dialog(page)).toContainText("Not sent yet · sends when online")
  expect(sent).toEqual([])
  worker.isDown = false
  await context.setOffline(false)
  await expect.poll(() => sent.map(({ name }) => name)).toEqual(["set"])
  await expect(dialog(page)).toContainText("Arrives on this phone, even with notunh closed.")
  expect(sent).toHaveLength(1)
})

for (const reason of ["Too far ahead", "At most 10 reminders at once"])
  test(`[G-62] a set the Worker refuses as "${reason}" says so in the sheet, which stays open, and nothing is kept`, async ({ page, context, fixture }) => {
    await stubReminders(context)
    // The Worker's own rule, deciding as it does (worker/reminders.mts), for every set
    let object: Decided<Watches> = { state: {}, v: Date.now(), proposers: {} }
    await routed(context, "**/api/reminders", async route => {
      const [proposed] = route.request().postDataJSON() as [Proposed<Command>, unknown]
      const device = route.request().headers().authorization?.match(/^Bearer ([\w-]+)\./)?.[1] ?? ""
      const { decided, answer } = decide(object, device, proposed, () => ({ refused: reason }), { pending: 32, bytes: 4096 })
      object = decided
      await route.fulfill({ json: answer })
    })
    await offered(page, fixture)
    await remindMe(page).click()
    await dialog(page).getByRole("button", { name: /^Remind me at / }).click()
    await expect(dialog(page)).toContainText(reason)
    await expect(dialog(page)).toBeVisible()
    await expect.poll(() => kept(page)).toEqual([])
    await expect(reminded(page)).toHaveCount(0)
  })

test("[G-63] a reminder's trip is planned again as the map loads only once the phone has moved, and is set again as the same reminder", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  const sets = () => sent.filter(({ name }) => name === "set")
  // An event's, as a trip walked now with no time to be there by is never planned again
  await offered(page, fixture)
  await remindMe(page).click()
  await dialog(page).getByRole("button", { name: /^Remind me at / }).click()
  await expect(dialog(page)).toBeHidden()
  await expect.poll(sets).toHaveLength(1)
  const [before] = await kept(page)
  // Loaded again where it was, nothing's told again. The home's, as the service worker now in control serves the
  // build's events, which a route no longer answers
  await open(page, fixture.origin, "/map/")
  await expect(you(page).open).toBeVisible()
  expect(sets()).toHaveLength(1)
  // Two kilometers north, it leaves earlier, once where the phone is and the live buses are known, or given up on
  await context.setGeolocation({ latitude: THOMPSON_HALL.latitude + 0.018, longitude: THOMPSON_HALL.longitude })
  await page.reload()
  await expect.poll(sets, { timeout: 30_000 }).toHaveLength(2)
  expect(sets().map(({ id }) => id)).toEqual([before.id, before.id])
  await expect.poll(async () => (await kept(page))[0]?.start).toBeLessThan(before.start)
  expect(sets()).toHaveLength(2)
})

test("[REM-06] walking the whole way, the card and its reminder's sheet say the same minutes and the same time to leave", async ({ page, context, fixture }) => {
  await stubReminders(context)
  await open(page, fixture.origin, "/map/")
  const { open: toDirections, to, option, arriveBy, arriveAt, walk } = directions(page)
  await toDirections.click()
  await to.fill(FAR!)
  await option(FAR!).first().click()
  await arriveBy.click()
  await arriveAt.fill(hhmm(Date.now() + 2 * HOUR))
  await arriveAt.dispatchEvent("change")
  await walk.click()
  await expect(walk).toContainText(/· leave \d/)
  const card = (await walk.textContent())!.match(/walk\s*(\d+) min.*leave (\d{1,2}:\d\d\s*[AP]M)/i)!
  // Far enough that a tenth of the walk is a minute or more
  expect(Number(card[1])).toBeGreaterThanOrEqual(10)
  await remindMe(page).click()
  await expect(dialog(page)).toContainText(/before you leave at .* min walk to/)
  const said = (await dialog(page).textContent())!.match(/before you leave at (\d{1,2}:\d\d\s*[AP]M) · (\d+) min walk to/)!
  expect([Number(said[2]), minutesOf(said[1])]).toEqual([Number(card[1]), minutesOf(card[2])])
})
