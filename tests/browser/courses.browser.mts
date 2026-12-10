// The courses on the map, on a phone, from the courses' fixtures (tests/courses/fixtures.mts) moved by whole weeks so
// their term is under way this week, and the clock set to this week's Tuesday: searching an instructor's name answers
// with their next class and its room; a section's page leads with its next meeting; saving a section puts it in
// Yours and You's week; and Remind me on an instructor's class is set for every meeting with nothing saved, which
// the section's page finds and changes to that meeting's alone. Screenshots go to NOTUNH_SHOTS when it's set

import { expect, devices, type BrowserContext, type Page } from "@playwright/test"
import { open, shoot, stubReminders, synced } from "./fixture.mts"
import { test as harness } from "./support/contexts.mts"
import { type CoursesIndex, type Section, type TermFile, courseOf } from "../../src/courses/course.mts"
import { emptyCalendar } from "../../src/courses/calendar.mts"
import { addDays, atClock, daysBetween, localDay, weekday } from "../../src/shared/time.mts"
import { fall } from "../courses/fixtures.mts"

// A phone whose storage is kept across loads, as a throwaway WebKit context's isn't, since a page here writes your
// things as it loads and the next reads them
const test = harness.extend({ context: async ({ persistentContext }, use) => use(persistentContext) })

const { defaultBrowserType, ...phone } = devices["iPhone 13"]
// Without the service worker, whose own fetches a page's routes can't answer, but for Remind, which needs it
test.use({ ...phone, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" }, timezoneId: "America/New_York", serviceWorkers: "block" })


/** This week's Monday, which the fall fixture's eighth week is moved to, so the term is under way whenever this runs */
const monday = addDays(localDay(Date.now()), -weekday(localDay(Date.now())))
const shift = daysBetween(addDays(fall.from, 49), monday)
const moved = (day: string) => addDays(day, shift)

const FILE = "/data/courses/fixture.json"
const sections: Section[] = fall.sections.map(section => ({
  ...section,
  from:     moved(section.from),
  to:       moved(section.to),
  meetings: section.meetings.map(meeting => ({ ...meeting, from: moved(meeting.from), to: moved(meeting.to) }))
}))
const term: TermFile = { code: fall.code, sections }
const index: CoursesIndex = {
  built:    Date.now(),
  // No holidays nor swaps, which wouldn't fall where the weeks moved to
  calendar: { ...emptyCalendar(), terms: { [fall.code]: { name: fall.name, start: moved(fall.from), end: moved(fall.to), reading: [] } } },
  terms:    [{ code: fall.code, name: fall.name, from: moved(fall.from), to: moved(fall.to), fetched: Date.now() - 3_600_000, sections: sections.length, file: FILE }],
  files:    [FILE]
}

/** The page, or every page of a context and in Chromium its service worker, served the moved fixtures in place of the build's courses */
const serveCourses = async (target: Page | BrowserContext) => {
  await target.route(/\/assets\/courses-[\w-]+\.json$/, route => route.fulfill({ json: index }))
  await target.route(`**${FILE}`, route => route.fulfill({ json: term }))
}

/** This week's Tuesday at a time, as the design's scene is */
const tuesday = (time: string) =>
  new Date(atClock(addDays(monday, 1), time))

test("searching an instructor's name answers with a row holding their next class and its room, and Directions", async ({ page, fixture }) => {
  await page.clock.setFixedTime(tuesday("13:40"))
  await serveCourses(page)
  await open(page, fixture.origin)
  await page.getByPlaceholder("Search campus").click()
  await page.getByPlaceholder("Search campus").fill("Benedetto")
  const row = page.getByRole("region", { name: "Instructors" }).locator("li", { hasText: "David Benedetto" })
  await expect(row).toContainText("Next class")
  await expect(row).toContainText("Kingsbury N343")
  await expect(row).toContainText("CS 518")
  await expect(row.getByRole("button", { name: "Directions ›" })).toBeVisible()
  await shoot(page, "search-instructor")

  // His page lists every section he teaches this week, Friday's room said to differ, and email last
  await row.getByRole("button", { name: /David Benedetto/ }).click()
  await expect(page).toHaveURL(/\/map\/person\//)
  await expect(page.locator(".view-label", { hasText: "Next" })).toBeVisible()
  await expect(page.locator(".view .rows")).toContainText("IT 791 (01)")
  await expect(page.locator(".view .rows")).toContainText("Kingsbury N113 · different room")
  await expect(page.locator(".view .line").last()).toContainText("Email")
  await expect(page.locator(".view").getByRole("link", { name: /RateMyProfessors/ })).toHaveAttribute("href", /\/1231\?q=David\+Benedetto$/)
  // No address anywhere, but You's placeholder for your own
  expect(await page.content()).not.toMatch(/mailto:|(?<!"you)@\w+\.edu/)
})

test("a section's page, at its own link, leads with its next meeting, then Directions, Save and Share", async ({ page, fixture }) => {
  await page.clock.setFixedTime(tuesday("13:40"))
  await serveCourses(page)
  await open(page, fixture.origin, "/map/section/202610/12496")
  const view = page.locator(".view")
  await expect(view.getByRole("heading", { name: "Introduction to Software Engineering" })).toBeVisible()
  await expect(view.locator(".view-label").first()).toHaveText("Next")
  await expect(view.locator(".view-when").first()).toContainText("Today")
  await expect(view.locator(".view-facts").first()).toContainText("Kingsbury N343")
  await expect(view.locator(".view-actions .button")).toHaveText(["Directions", "Save", "Share"])
  await expect(view.locator(".line").first()).toContainText("N113")
  // Each instructor links out to their RateMyProfessors search, in a tab of its own, and nothing of it is read here
  const rmp = view.locator(".line", { hasText: "Instructor" }).getByRole("link", { name: "RateMyProfessors ›" })
  await expect(rmp).toHaveAttribute("href", "https://www.ratemyprofessors.com/search/professors/1231?q=David+Benedetto")
  await expect(rmp).toHaveAttribute("target", "_blank")
  await expect(rmp).toHaveAttribute("rel", "noopener")
  await shoot(page, "section")

  // Directions plans getting there by its start, and Back comes back to the page
  await view.getByRole("button", { name: "Directions" }).click()
  await expect(page.getByPlaceholder("Where to?")).toHaveValue("Kingsbury Hall")
  await expect(page.getByRole("button", { name: "Arrive by" })).toHaveAttribute("aria-pressed", "true")
  await page.goBack()
  await expect(page).toHaveURL(/\/map\/section\/202610\/12496$/)
  await expect(view.getByRole("heading", { name: "Introduction to Software Engineering" })).toBeVisible()
})

test("a section saved is your next class in Yours and in You's week, once whichever of a cross-listed pair is saved", async ({ page, fixture }) => {
  await page.clock.setFixedTime(tuesday("09:00"))
  await serveCourses(page)
  await open(page, fixture.origin, "/map/section/202610/12496")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Back" }).click()

  // Next today, it's the card that leads the day
  const next = page.locator(".next")
  await expect(next).toContainText("CS 518")
  await expect(next).toContainText("Kingsbury N343")
  await page.getByRole("button", { name: "You", exact: true }).click()
  await expect(page.getByText("My courses · 1")).toBeVisible()
  const week = page.getByLabel("Your week")
  await expect(week.locator(".week-class")).toHaveCount(3)
  await expect(week).toContainText("N113")
  await page.getByRole("button", { name: "Subscribe" }).scrollIntoViewIfNeeded()
  await shoot(page, "my-courses")

  // A pair cross-listed with each other, pasted, is one class
  const pair = fall.sections.find(section => section.crossListed.some(crn => fall.sections.some(other => other.crn === crn)) && section.meetings.some(meeting => meeting.days))!
  await page.getByLabel("Add courses").fill(`${pair.crn} ${pair.crossListed[0]}`)
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByText("My courses · 2")).toBeVisible()
  expect(await synced(page, "courses-saved")).toHaveLength(2)
})

test("a code typed in You lists its course's sections as it's typed, one tap saves one, and it's in Yours", async ({ page, fixture }) => {
  await page.clock.setFixedTime(tuesday("09:00"))
  await serveCourses(page)
  await open(page, fixture.origin, "/map/you")
  const field = page.getByLabel("Add courses")
  await field.click()
  await field.pressSequentially("cs518")
  const course = page.getByRole("region", { name: "CS 518" })
  const row = course.locator("li", { hasText: "12496" })
  await expect(row).toContainText("CS 518 (01)")
  await expect(row).toContainText("Kingsbury N343")
  await expect(row).toContainText("Benedetto")
  // Above the keyboard's top, wherever the field sits in You
  await expect(row).toBeInViewport()
  await shoot(page, "add-by-code")

  await row.getByRole("button", { name: "Save CS 518 (01)" }).click()
  await expect(row.getByRole("button", { name: "Save CS 518 (01)" })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText("My courses · 1")).toBeVisible()
  await expect(page.getByRole("list", { name: "Saved sections" })).toContainText("CS 518 (01)")
  await shoot(page, "add-saved")

  // Tapped again, it's forgotten, and saved again it's your next class on the home
  await row.getByRole("button", { name: "Save CS 518 (01)" }).click()
  await expect(page.getByText("My courses", { exact: true })).toBeVisible()
  await expect.poll(async () => await synced(page, "courses-saved") ?? []).toEqual([])
  await row.getByRole("button", { name: "Save CS 518 (01)" }).click()
  // Kept before the next load, as a tap a moment before leaving would be
  await expect.poll(() => synced(page, "courses-saved")).toHaveLength(1)
  await page.goto(`${fixture.origin}/map/`)
  await expect(page.locator(".next")).toContainText("CS 518")
})

test("a title typed in You finds its course by name, a few courses at first and the rest on asking", async ({ page, fixture }) => {
  await page.clock.setFixedTime(tuesday("09:00"))
  await serveCourses(page)
  await open(page, fixture.origin, "/map/you")
  const field = page.getByLabel("Add courses")
  await field.fill("software engineering")
  await expect(page.getByRole("region", { name: "CS 518" })).toContainText("12496")
  await shoot(page, "add-by-title")

  const courses = page.locator(".add-courses").getByRole("region")
  await field.fill("psychology")
  await expect(courses).toHaveCount(5)
  const more = page.getByRole("button", { name: /^\d+ more courses$/ })
  const rest = Number((await more.textContent())!.match(/\d+/)![0])
  await shoot(page, "add-more")
  await more.click()
  await expect(courses).toHaveCount(5 + rest)
  await expect(more).toBeHidden()
})

test("today has every class still to come, not just the next: the sooner as the card, the rest in the day's list", async ({ page, fixture }) => {
  await page.clock.setFixedTime(tuesday("07:00"))
  await serveCourses(page)
  // Two sections meeting on Tuesdays, one only before noon and one only after
  const tuesdays = (section: Section) =>
    section.meetings.filter(meeting => meeting.days.includes("T"))
  const meetsOnly = (isThen: (start: number) => boolean) =>
    fall.sections.find(section => tuesdays(section).length > 0 && tuesdays(section).every(meeting => isThen(meeting.start)))!
  const [morning, afternoon] = [meetsOnly(start => start >= 8 * 60 && start < 12 * 60), meetsOnly(start => start >= 13 * 60)]
  await page.addInitScript(keys => localStorage.setItem("courses-saved", JSON.stringify(keys)), [afternoon, morning].map(section => `${fall.code}:${section.crn}`))
  await open(page, fixture.origin)
  // The sooner is the card, said there alone, and the later is in its place in the day's list, as yours
  await expect(page.locator(".next")).toContainText(courseOf(morning))
  await expect(page.getByRole("list", { name: "Today" }).locator("li.yours")).toHaveText([new RegExp(courseOf(afternoon))])
})

test.describe(() => {
  test.use({ serviceWorkers: "allow" })

  test("Remind me on an instructor's next class is for every meeting of it by default, with nothing saved, and the section's page finds that one reminder, which it changes to that meeting's alone", async ({ page, context, fixture, browserName }) => {
    test.skip(browserName !== "chromium", "Only Chromium's push can be stubbed this way")
    await page.clock.setFixedTime(tuesday("08:00"))
    const { sent } = await stubReminders(context)
    const watched = () => sent.map(({ body }) => body?.watch)
    await serveCourses(context)
    await open(page, fixture.origin)
    await page.getByPlaceholder("Search campus").click()
    await page.getByPlaceholder("Search campus").fill("Benedetto")
    await page.getByRole("button", { name: /David Benedetto/ }).click()
    await expect(page.locator(".view-label", { hasText: "Next" })).toBeVisible()
    await page.getByRole("button", { name: "Remind me", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Remind me" })
    const meetings = sheet.getByRole("group", { name: "For" })
    await expect(meetings.getByRole("button", { pressed: true })).toHaveText(/^Every CS \d{3} meeting$/)
    await expect(meetings.getByRole("button", { pressed: false })).toHaveText(/^\w+ only$/)
    await shoot(page, "built-sheet-class")
    await sheet.getByRole("button", { name: /^Remind me at / }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole("button", { name: / reminder$/ })).toHaveAttribute("aria-pressed", "true")
    await expect.poll(() => sent.length).toBeGreaterThan(0)
    const kept = async () => Object.values((await page.evaluate(async () => (await (await caches.open("reminders-v1")).match("/state.json"))!.json()) as { document: { reminders: Record<string, { queue?: { section: string, next: unknown[] } }> } }).document.reminders)
    const [every] = await kept()
    expect(every.queue?.section).toMatch(/^202610:\d{5}$/)
    expect(every.queue?.next.length).toBeGreaterThan(0)

    // The section's own page finds the same reminder, pressed, and changed to today's meeting alone it's still one
    await open(page, fixture.origin, `/map/section/${every.queue!.section.replace(":", "/")}`)
    await page.getByRole("button", { name: / reminder$/ }).click()
    await expect(meetings.getByRole("button", { pressed: true })).toHaveText(/^Every /)
    await meetings.getByRole("button", { name: / only$/ }).click()
    await sheet.getByRole("button", { name: /^Remind me at / }).click()
    await expect(sheet).toBeHidden()
    await expect.poll(async () => (await kept()).map(({ queue }) => queue)).toEqual([undefined])
    expect(watched().length).toBeGreaterThan(0)
    // The Worker hears a time and a place, never the class
    expect(JSON.stringify(sent)).not.toMatch(/CS \d{3}|Benedetto/)
    expect(await synced(page, "courses-saved") ?? []).toEqual([])
  })
})
