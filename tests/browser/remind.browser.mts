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
