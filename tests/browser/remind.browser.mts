// Remind me on a phone, in Chromium, with pushes stubbed as a phone has them (stubReminders in fixture.mts): the one
// sheet from an event's page and a place's, each setting a reminder the button then says the time of and opens again
// to cancel; You listing every reminder with how this phone stands, and keeping them as won't arrive once
// notifications are turned off, until they're on again; on iPhone in Safari, the three steps to the Home Screen app;
// and the home, today's reminder in Today at its time, and the strip in the poster blue. Screenshots go to
// NOTUNH_SHOTS when it's set, light and dark

import { test as base, expect, devices, type Page } from "@playwright/test"
import { type Fixture, open, shoot, startFixture, stubReminders } from "./fixture.mts"
import { segmentOf } from "../../src/map/link.mts"
import type { Kept } from "../../src/reminders/reminder.mts"
import { atClock, localDay } from "../../src/shared/time.mts"

const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!)
    await use(fixture)
    await fixture.close()
  }
})

const { defaultBrowserType, ...phone } = devices["iPhone 13"]
// Every other origin, like Umo and the map's tiles, is out of reach; on campus, so there's a way to plan
test.use({ ...phone, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" }, timezoneId: "America/New_York", geolocation: { latitude: 43.137, longitude: -70.933 }, permissions: ["geolocation"] })
test.skip(({ browserName }) => browserName !== "chromium", "Pushes are stubbed through Chromium's PushManager")

/** An event at Kingsbury Hall a couple of hours on, on the real clock, as the location's fixes are */
const eventSoon = (title = "Career Night") => {
  const start = Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 2 * 3_600_000
  return { id: "25live:test", title, start, end: start + 75 * 60_000, place: "Kingsbury Hall", where: "N101", source: "25live", url: "https://example.edu" }
}

/** The page served one event in place of the build's */
const serveEvent = async (page: Page, event: ReturnType<typeof eventSoon>) =>
  page.route(/\/assets\/events-[\w-]+\.json$/, route => route.fulfill({ json: { fetched: Date.now(), events: [event] } }))

const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Remind me" })

/** The reminders this phone keeps, as the page and the service worker share them */
const kept = async (page: Page) =>
  Object.values((await page.evaluate(async () => (await (await caches.open("reminders-v1")).match("/state.json"))?.json()) as { document: { reminders: Record<string, Kept> } } | undefined)?.document.reminders ?? {})

/** Light, then dark, each shot under its name */
const shootBoth = async (page: Page, name: string) => {
  await shoot(page, name)
  await page.emulateMedia({ colorScheme: "dark" })
  await shoot(page, `${name}-dark`)
  await page.emulateMedia({ colorScheme: "light" })
}

test("an event's Remind me opens the one sheet, which sets a reminder to be there at its start, and the button then says when and opens it again to cancel", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  const event = eventSoon()
  await serveEvent(page, event)
  await open(page, fixture.origin, `/map/event/${segmentOf(event.id)}`)
  await expect(page.locator(".view").getByRole("heading", { name: "Career Night" })).toBeVisible()
  // No arrival offsets to pick: it's for the start
  await expect(page.getByRole("group", { name: "Be there" })).toHaveCount(0)
  await page.getByRole("button", { name: "Remind me", exact: true }).click()
  const sheet = sheetOf(page)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole("group", { name: "Heads-up" }).getByRole("button", { pressed: true })).toHaveText("5 min")
  await expect(sheet.getByText("Arrives on this phone, even with notunh closed.")).toBeVisible()
  await shootBoth(page, "built-sheet-event")
  await sheet.getByRole("group", { name: "Heads-up" }).getByRole("button", { name: "10 min" }).click()
  const set = sheet.getByRole("button", { name: /^Remind me at / })
  const at = (await set.textContent())!.replace("Remind me at ", "").trim()
  await set.click()
  await expect(sheet).toBeHidden()

  const pressed = page.getByRole("button", { name: `${at} reminder` })
  await expect(pressed).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => sent.filter(({ name }) => name === "set").length).toBe(1)
  const [reminder] = await kept(page)
  expect(reminder).toMatchObject({ headsUp: 600, visit: { occurrence: { id: event.id }, arriveBy: event.start, offset: 0 } })
  // The Worker hears a time, never the event
  expect(JSON.stringify(sent)).not.toContain("Career Night")

  // The heads-up chosen is the next one's to start with, and the same button opens the same sheet to cancel it
  await pressed.click()
  await expect(sheet.getByRole("group", { name: "Heads-up" }).getByRole("button", { pressed: true })).toHaveText("10 min")
  await sheet.getByRole("button", { name: "Cancel reminder" }).click()
  await expect(page.getByRole("button", { name: "Remind me", exact: true })).toBeVisible()
  await expect.poll(() => sent.filter(({ name }) => name === "cancel").length).toBe(1)
  await expect.poll(() => kept(page)).toEqual([])
  await page.getByRole("button", { name: "Remind me", exact: true }).click()
  await expect(sheet.getByRole("group", { name: "Heads-up" }).getByRole("button", { pressed: true })).toHaveText("10 min")
})

test("a place's Remind me asks in its sheet when to be there by, the next whole hour to begin with, and sets a reminder to be there then", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  await open(page, fixture.origin, "/map/place/Kingsbury+Hall")
  await expect(page.locator(".view").getByRole("heading", { name: "Kingsbury Hall" })).toBeVisible()
  // No time field on the page itself, which would be left dead without the Worker
  await expect(page.getByLabel("Be there by")).toHaveCount(0)
  await page.getByRole("button", { name: "Remind me", exact: true }).click()
  const sheet = sheetOf(page)
  const by = sheet.getByLabel("Be at Kingsbury Hall by")
  await expect(by).toHaveValue(/^\d{2}:00$/)
  // Two hours on, at a whole hour, as a time typed is the next one on the clock
  const hour = (new Date(Date.now() + 2 * 3_600_000).getHours() + 24) % 24
  const asked = `${String(hour).padStart(2, "0")}:00`
  await by.fill(asked)
  await by.dispatchEvent("change")
  await shootBoth(page, "built-sheet-place")
  await sheet.getByRole("button", { name: /^Remind me at / }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole("button", { name: / reminder$/ })).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => sent.length).toBe(1)
  const [reminder] = await kept(page)
  expect(reminder.visit).toMatchObject({ destination: { place: "Kingsbury Hall", where: "" }, offset: 0 })
  expect(new Date(reminder.visit!.arriveBy).getHours()).toBe(hour)
  expect(reminder.end).toBeLessThanOrEqual(reminder.visit!.arriveBy / 1000)
})

/** Today at a time on Durham's clock, as the scene is set */
const todayAt = (time: string) =>
  atClock(localDay(Date.now()), time)

/** An event today at 3 PM, with the clock at 1 PM, where you are unknown, so its reminder is to be there by its start */
const afternoon = async (page: Page, title = "Career Night") => {
  await page.context().clearPermissions()
  await page.clock.setFixedTime(todayAt("13:00"))
  const start = todayAt("15:00")
  const event = { id: `25live:${title.toLowerCase().replaceAll(" ", "-")}`, title, start, end: start + 75 * 60_000, place: "Kingsbury Hall", where: "N101", source: "25live", url: "https://example.edu" }
  await serveEvent(page, event)
  return event
}

/** Sets a reminder from the page shown, as it's offered */
const remindHere = async (page: Page) => {
  await page.getByRole("button", { name: "Remind me", exact: true }).click()
  await sheetOf(page).getByRole("button", { name: /^Remind me at / }).click()
  await expect(sheetOf(page)).toBeHidden()
}

test("You lists every reminder kept with how this phone stands, and keeps them as won't arrive once notifications are off, when the Worker forgets the device, until they're on again, when each is set again", async ({ page, context, fixture }) => {
  const { sent, watches } = await stubReminders(context)
  const event = await afternoon(page)
  await open(page, fixture.origin, `/map/event/${segmentOf(event.id)}`)
  await remindHere(page)
  await open(page, fixture.origin, "/map/place/Kingsbury+Hall")
  await remindHere(page)
  await expect.poll(() => Object.keys(watches()).length).toBe(2)

  await open(page, fixture.origin, "/map/you")
  const list = page.getByRole("list", { name: "Reminders" })
  await expect(page.getByText("This phone gets reminders.")).toBeVisible()
  await expect(list.getByRole("listitem")).toHaveCount(2)
  await expect(list.getByRole("button", { name: /Leave for Career Night/ })).toContainText("2:55 PM")
  await expect(list.getByRole("button", { name: /Leave for Kingsbury Hall/ })).toBeVisible()
  await shootBoth(page, "built-you")

  // A tap opens its sheet, to change or cancel
  await list.getByRole("button", { name: /Leave for Career Night/ }).click()
  await expect(sheetOf(page).getByRole("button", { name: "Cancel reminder" })).toBeVisible()
  await sheetOf(page).getByRole("button", { name: "Close" }).click()

  // Notifications turned off in Settings: both kept, each won't arrive, the fix said once, and the Worker forgets the device
  await page.evaluate(() => localStorage.setItem("test-permission", "denied"))
  await page.reload()
  await expect(page.getByText("Notifications are off for notunh,")).toBeVisible()
  await expect(list.getByText("Won't arrive")).toHaveCount(2)
  await expect.poll(() => Object.keys(watches()).length).toBe(0)
  expect(await kept(page)).toHaveLength(2)
  await shootBoth(page, "built-you-off")

  // On again, each is set again as the map loads
  const sets = sent.filter(({ name }) => name === "set").length
  await page.evaluate(() => localStorage.setItem("test-permission", "granted"))
  await page.reload()
  await expect(page.getByText("This phone gets reminders.")).toBeVisible()
  await expect.poll(() => Object.keys(watches()).length).toBe(2)
  expect(sent.filter(({ name }) => name === "set").length).toBe(sets + 2)
  await expect(list.getByText("Won't arrive")).toHaveCount(0)
})

test("with notifications off, the sheet says where to turn them on and offers Try again, which sets it once they are", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  await afternoon(page)
  await open(page, fixture.origin, "/map/place/Kingsbury+Hall")
  await page.evaluate(() => localStorage.setItem("test-permission", "denied"))
  await page.reload()
  await page.getByRole("button", { name: "Remind me", exact: true }).click()
  const sheet = sheetOf(page)
  await expect(sheet.getByText("Notifications are off for notunh.")).toBeVisible()
  await shoot(page, "built-sheet-denied")
  await page.evaluate(() => localStorage.setItem("test-permission", "granted"))
  await sheet.getByRole("button", { name: "Try again" }).click()
  await expect(sheet).toBeHidden()
  await expect.poll(() => sent.length).toBe(1)
})

test("on iPhone in Safari, Remind me's sheet lists the three steps to the Home Screen app, and sets nothing", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  await afternoon(page)
  await open(page, fixture.origin, "/map/place/Kingsbury+Hall")
  await page.evaluate(() => localStorage.setItem("test-push", "install"))
  await page.reload()
  await page.getByRole("button", { name: "Remind me", exact: true }).click()
  const sheet = sheetOf(page)
  await expect(sheet.getByText("iPhone sends reminders only to the Home Screen app.")).toBeVisible()
  await expect(sheet.getByRole("listitem")).toHaveText([/^Tap Share/, "Tap Add to Home Screen.", "Open notunh from there and tap Remind me again."])
  await expect(sheet.getByRole("button", { name: /^Remind me at / })).toBeDisabled()
  await shootBoth(page, "built-sheet-ios")
  expect(sent).toEqual([])
})

test("the home shows today's reminder in Today at the time it pings, and the next to ping as a strip under the search, which opens You", async ({ page, context, fixture }) => {
  await stubReminders(context)
  const event = await afternoon(page)
  await open(page, fixture.origin, `/map/event/${segmentOf(event.id)}`)
  await remindHere(page)
  await open(page, fixture.origin, "/map/place/Kingsbury+Hall")
  await remindHere(page)
  await open(page, fixture.origin)
  const strip = page.locator(".reminder-strip")
  // The place's, by the next whole hour, 2 PM, pings first
  await expect(strip).toHaveText(/^1:55 PM leave for Kingsbury Hall\s*1 more ›$/)
  const today = page.getByRole("list", { name: "Today" })
  await expect(today.getByRole("button", { name: /Leave for Career Night/ })).toContainText(/2:55 PM.*Reminder · there 3:00 PM/)
  await expect(today.getByRole("button", { name: /Leave for Kingsbury Hall/ })).toContainText(/1:55 PM.*Reminder · there 2:00 PM/)
  // Not under Yours, which is beyond today
  await expect(page.getByRole("list", { name: "Yours" }).getByText(/Leave for/)).toHaveCount(0)
  await shootBoth(page, "built-home")
  await today.getByRole("button", { name: /Leave for Kingsbury Hall/ }).scrollIntoViewIfNeeded()
  await shootBoth(page, "built-home-today")
  await page.locator(".panel-body").evaluate(body => body.scrollTo({ top: 0 }))
  await strip.click()
  await expect(page).toHaveURL(/\/map\/you$/)
  await expect(page.getByRole("list", { name: "Reminders" }).getByRole("listitem")).toHaveCount(2)
})

test("a running laundry machine offers Remind me, whose sheet says when it's done and sets a reminder at that time, which You lists and its push names", async ({ page, context, fixture }) => {
  const { sent } = await stubReminders(context)
  await page.clock.setFixedTime(todayAt("20:00"))
  const now = todayAt("20:00")
  const machine = { id: "m4", room: "loc_755d1e", number: "4", kind: "washer", model: "W", status: "running", raw: "RUNNING", at: now, remaining: 38 * 60 }
  await page.route("**/api/laundry/rooms/loc_755d1e", route => route.fulfill({ json: { at: now, isStale: false, machines: [machine], history: {} } }))
  await open(page, fixture.origin, "/laundry/adams-tower/")
  const tile = page.locator(".machine", { hasText: "38 min" })
  await tile.getByRole("button", { name: "Remind me", exact: true }).click()
  const sheet = sheetOf(page)
  await expect(sheet.getByText("When Washer 4 in Adams Tower is done, about 38 min from now.")).toBeVisible()
  await expect(sheet.getByRole("group", { name: "Heads-up" })).toHaveCount(0)
  await shootBoth(page, "built-sheet-laundry")
  await sheet.getByRole("button", { name: "Remind me when done" }).click()
  await expect(sheet).toBeHidden()
  await expect(tile.getByRole("button", { name: "8:38 PM reminder" })).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => sent.length).toBe(1)
  // The Worker hears a time a minute past done, woken a minute before it, so at done, and nothing of the machine
  const done = Math.round((now + 38 * 60_000) / 1000)
  expect(sent[0].body!.watch).toEqual({ at: done + 60, lead: 60 })
  expect(JSON.stringify(sent)).not.toMatch(/Washer|Adams/)
  const [reminder] = await kept(page)
  expect(reminder).toMatchObject({ start: done, laundry: { room: "loc_755d1e", machine: "Washer 4" }, to: { name: "Adams Tower" } })

  await open(page, fixture.origin, "/map/you")
  await expect(page.getByRole("list", { name: "Reminders" }).getByRole("button", { name: /Washer 4 done/ })).toContainText("8:38 PM")
})
