// Your calendars, out and in, against the Worker's app: your feed, which a saved section is in and a forgotten one
// leaves, made anew to end the old address, made anew offline, and offered on a linked device as it's made on the
// other; and a calendar imported here, its events in Your week by their own titles. Each known bug is the right
// behavior, marked as failing by its id, after what already works. Sections are saved and devices linked by the
// Worker's procedures (sync.support.mts), as a page of theirs would, so a spec starts where its own steps begin

import type { Page } from "@playwright/test"
import { type Fixture, open } from "../fixture.mts"
import { expect, keptThings, phone, setOffline, show, test } from "../support/contexts.mts"
import { terms } from "../support/data.mts"
import { SAVED, keyOf } from "../../../src/courses/saved.mts"
import { courseOf } from "../../../src/courses/course.mts"
import { calendarPath } from "../../../src/social/calendar.mts"
import { FEED } from "../../../src/shared/sync.mts"
import { localDay } from "../../../src/shared/time.mts"
import { type Someone, deviceOf } from "./pin.support.mts"
import { account, feedToken, linkedPair, write } from "./sync.support.mts"

test.use({ ...phone, hasWorker: true })

const YOU = "/map/you"

/** The sections of the terms not over, by the key a save keeps, with a section number a title can name */
const live = terms.filter(({ to }) => to >= localDay(Date.now())).flatMap(term =>
  term.sections.filter(({ section, meetings }) => /^\d{1,2}$/.test(section) && meetings.some(({ days }) => days)).map(section => ({ term, section, key: keyOf(term.code, section.crn) })))

const [saved] = live

/** A section saved for a device's person, as a save on another of their devices sends it */
const save = (who: Someone) =>
  write(who, SAVED, [saved.key])

/** Your feed by its token, as a calendar app asks for it */
const feed = (fixture: Fixture, token: string) =>
  fetch(fixture.origin + calendarPath("feed", token))

/** Whether this browser has your things still to send of a key, as kept (src/shell/sync.mts) */
const isUnsent = async (page: Page, key: string) =>
  (await keptThings(page))?.unsent.includes(key) ?? false

/** You with a section saved, its feed made by Copy link, and the feed's token */
const withFeed = async (page: Page, fixture: Fixture) => {
  await open(page, fixture.origin, YOU)
  await account(page).copyLink.click()
  await expect(account(page).subscribe).toBeVisible()
  return feedToken(page)
}

test("the build has a section of a term not over, which a title can name", () => {
  expect(saved).toBeDefined()
})

test("[G-67] your feed has a section saved and not one forgotten, and a new link ends the old address at once, the new one kept by the calendar app alone", async ({ fixture, persistentContext }) => {
  test.skip(!saved, "the build has no section of a term not over")
  // Loaded twice, which a throwaway WebKit context forgets your things between
  const { who, page } = await deviceOf(fixture, persistentContext)
  await save(who)
  const token = await withFeed(page, fixture)
  const course = courseOf(saved.section)
  const first = await feed(fixture, token)
  expect([first.status, first.headers.get("cache-control")]).toEqual([200, "private, no-store"])
  expect(await first.text()).toContain(`SUMMARY:${course}`)

  // Forgotten, it's gone from the feed once the Worker has it
  await page.getByRole("button", { name: new RegExp(`^Forget ${course}`) }).click()
  await expect.poll(async () => (await (await feed(fixture, token)).text()).includes(`SUMMARY:${course}`)).toBe(false)

  // A new link: the old address is no calendar's, and the new one is
  await write(who, SAVED, [saved.key])
  await page.reload()
  await expect(account(page).subscribe).toBeVisible()
  await page.getByRole("button", { name: "New link", exact: true }).click()
  await expect(account(page).said("New link made; the old one no longer works.")).toBeVisible()
  const made = await feedToken(page)
  expect(made).not.toBe(token)
  expect((await feed(fixture, token)).status).toBe(404)
  const now = await feed(fixture, made)
  expect([now.status, now.headers.get("cache-control")]).toEqual([200, "private, no-store"])
  expect(await now.text()).toContain(`SUMMARY:${course}`)
})

test("[CAL-01] a new link made offline, which said it failed, leaves the old address working and offered once the phone's back online, or says the new one took", async ({ fixture, context }) => {
  test.fail()
  test.skip(!saved, "the build has no section of a term not over")
  const { who, page } = await deviceOf(fixture, context)
  await save(who)
  const token = await withFeed(page, fixture)
  await setOffline(context, fixture, true)
  await page.getByRole("button", { name: "New link", exact: true }).click()
  await expect(account(page).said("Couldn't make your link; try again online.")).toBeVisible()
  await setOffline(context, fixture, false)
  // Back online and to the page, with nothing else done, it's exchanged what it had to send
  const asked = fixture.requests.filter(path => path === "/api/state").length
  await show(page)
  await expect.poll(async () => fixture.requests.filter(path => path === "/api/state").length > asked && !await isUnsent(page, FEED)).toBe(true)
  const offered = await account(page).subscribe.count() ? await feedToken(page) : undefined
  if ((await feed(fixture, token)).status === 200)
    // Undone, the old address is still offered
    expect(offered).toBe(token)
  else
    // Kept, the page offers the new one, which answers, and no longer says it failed
    expect([offered && (await feed(fixture, offered)).status, await account(page).said("Couldn't make your link").count()]).toEqual([200, 0])
})

test.describe("a linked device's You, left open", () => {
  /** Two linked devices, each on You with a section saved, the feed made on the first, and its token */
  const both = async (fixture: Fixture, context: Parameters<typeof deviceOf>[1], other: Parameters<typeof deviceOf>[1]) => {
    const [first, second] = await linkedPair(fixture.origin)
    await save(first)
    const { page } = await deviceOf(fixture, context, first)
    const token = await withFeed(page, fixture)
    const { page: theirs } = await deviceOf(fixture, other, second)
    await open(theirs, fixture.origin, YOU)
    await expect.poll(() => feedToken(theirs)).toBe(token)
    await page.getByRole("button", { name: "New link", exact: true }).click()
    await expect(account(page).said("New link made; the old one no longer works.")).toBeVisible()
    return { theirs, made: await feedToken(page) }
  }

  test("offers the new link another made, and not the address it ended, once it's come back to", async ({ fixture, context, anotherContext }) => {
    const { theirs, made } = await both(fixture, context, anotherContext())
    await show(theirs)
    await expect.poll(() => feedToken(theirs)).toBe(made)
  })

  test("[SYNC-11] offers the new link another made while it stays open, and not the address it ended", async ({ fixture, context, anotherContext }) => {
    test.fail()
    const { theirs, made } = await both(fixture, context, anotherContext())
    await expect.poll(() => feedToken(theirs)).toBe(made)
  })
})

test("[CAL-04] a calendar's event named for a section, at a time the section doesn't meet, keeps its own title in Your week", async ({ fixture, context }) => {
  test.skip(!saved, "the build has no section of a term not over")
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, YOU)
  // Office hours at six every morning for a fortnight from today, when no class starts
  const { subject, number, section, meetings } = saved.section
  expect(meetings.every(({ start }) => Math.abs(start - 6 * 60) > 15)).toBe(true)
  const day = localDay(Date.now()).replaceAll("-", "")
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//notunh tests//EN", "X-WR-CALNAME:Office hours",
    "BEGIN:VEVENT", "UID:office-hours@notunh.test", `DTSTAMP:${day}T000000Z`,
    `DTSTART;TZID=America/New_York:${day}T060000`, `DTEND;TZID=America/New_York:${day}T063000`, "RRULE:FREQ=DAILY;COUNT=14",
    `SUMMARY:Office hours [${subject}${number}.${section}-FA26]`, "LOCATION:Online", "END:VEVENT",
    "END:VCALENDAR", ""
  ].join("\r\n")
  const chosen = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Choose a file", exact: true }).click()
  await (await chosen).setFiles({ name: "office-hours.ics", mimeType: "text/calendar", buffer: Buffer.from(ics) })
  await expect(page.getByRole("list", { name: "Calendars" })).toContainText("Office hours")
  const week = page.getByLabel("Your week")
  await expect(week).toContainText("6:00")
  await expect(week).toContainText("Office hours")
})
