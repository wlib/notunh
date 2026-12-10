// The new event's form (src/map/ui/NewEvent.tsx), one page against the build's own places, with no Worker behind it:
// Where's suggestions, by tap and by key; a start already past, and an end before its start; the times added after
// the first; the chips' place in the Tab order; and a title at its limit. What already works is asserted first in
// each, so a known bug's test fails on the bug alone. Posting, and what the Worker says of it, are pin.browser.mts's
// and ../social.browser.mts's

import type { Page } from "@playwright/test"
import * as v from "valibot"
import { open } from "../fixture.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { sheet } from "../support/app.mts"
import { named } from "../support/data.mts"
import { Gazetteer } from "../../../src/places/gazetteer.mts"
import { SHORT, placeNames } from "../../../src/social/event.mts"
import { urlOf } from "../../../src/map/link.mts"
import { addDays, atClock, localDay } from "../../../src/shared/time.mts"
import { eventForm } from "./pin.support.mts"

// The form's requests are counted by a route, which a service worker in control would hide from WebKit
test.use({ ...phone, serviceWorkers: "block" })

const names = placeNames(v.parse(Gazetteer, named("gazetteer") ?? { places: [] }).places)

/** The word most of the build's places end with, as "Hall" is, which typed finds several of them */
const COMMON = Object.entries(Object.groupBy(names.map(name => name.split(" ").at(-1)!.toLowerCase()), word => word))
  .toSorted(([, a], [, b]) => b!.length - a!.length)[0]?.[0] ?? ""

/** A place the form opens at, the first by name that the common word doesn't find */
const PLACE = names.find(name => !name.toLowerCase().includes(COMMON)) ?? names[0]

/** Today, on Durham's clock, at a time of day */
const todayAt = (clock: string) =>
  atClock(localDay(Date.now()), clock)

/** The form, opened at a place or with none, once it's there to fill */
const opened = async (page: Page, origin: string, place?: string) => {
  await open(page, origin, urlOf({ kind: "new", place }))
  const form = eventForm(page)
  await expect(form.heading).toHaveText("New event")
  return form
}

/**
 * Every time makePin is asked, each answered as a Worker that's down would, by a device the Worker had no cookie for,
 * as a device is made only once the Worker says it has none (src/reminders/browser/store.mts)
 */
const posts = async (page: Page) => {
  const asked: unknown[] = []
  await page.route("**/api/session", route => route.fulfill({ status: 204 }))
  await page.route("**/api/makePin", route => {
    asked.push(route.request().postDataJSON())
    return route.fulfill({ status: 503, body: "Down for now" })
  })
  return asked
}

test("the build has places enough to suggest several for one word", () => {
  expect(names.filter(name => name.toLowerCase().includes(COMMON)).length).toBeGreaterThan(3)
})

test("Where suggests the places a word finds, a tap on one takes it, and leaving the field takes the first", async ({ page, fixture }) => {
  const form = await opened(page, fixture.origin)
  await form.where.fill(COMMON)
  await expect(form.places).toBeVisible()
  const offered = await form.options.allTextContents()
  expect(offered.length).toBeGreaterThan(2)
  await form.options.nth(1).click()
  await expect(form.where).toHaveValue(offered[1])
  await expect(form.places).toBeHidden()
  await form.where.fill(COMMON)
  await expect(form.options.first()).toHaveText(offered[0])
  await form.what.focus()
  await expect(form.where).toHaveValue(offered[0])
})

test("[PIN-02] a tap on Where exactly, while Where's suggestions lie over it, takes no place but what was typed or the first found", async ({ page, fixture }) => {
  const form = await opened(page, fixture.origin)
  await form.where.fill(COMMON)
  await expect(form.places).toBeVisible()
  const [first] = await form.options.allTextContents()
  // Where in the field a suggestion other than the first lies over it, if any does, else its middle
  const at = await form.exactly.evaluate((field, first) => {
    const { left, top, width, height } = field.getBoundingClientRect()
    for (let y = 2; y < height; y += 4) {
      const over = document.elementFromPoint(left + width / 2, top + y)?.closest("[role=option]")
      if (over && over.textContent !== first)
        return { x: width / 2, y }
    }
    return { x: width / 2, y: height / 2 }
  }, first)
  await form.exactly.click({ force: true, position: at })
  await expect(form.places).toBeHidden()
  expect([COMMON, first]).toContain(await form.where.inputValue())
})

test("[PIN-02] words that name nowhere the map knows stay in Where once it's left, with a word saying so", async ({ page, fixture }) => {
  const form = await opened(page, fixture.origin)
  await form.where.fill("zzzz nowhere")
  await expect(form.places).toBeHidden()
  await form.what.focus()
  await expect(form.where).not.toBeFocused()
  await expect(form.where).toHaveValue("zzzz nowhere")
  await expect(form.where.and(page.locator("[aria-invalid=true]")).or(sheet(page).panel.getByRole("alert")).or(sheet(page).panel.getByRole("status")).first()).toBeVisible()
})

test("[PIN-03] Where is a combobox as the home's search is: the arrow keys move through its places, Enter takes the one they're on and goes on to the next field, and Escape shuts the list", async ({ page, fixture }) => {
  const form = await opened(page, fixture.origin)
  await form.where.fill(COMMON)
  await expect(form.places).toBeVisible()
  const offered = await form.options.allTextContents()
  expect(offered.length).toBeGreaterThan(2)
  // Escape shuts the list, leaving what was typed
  await page.keyboard.press("Escape")
  await expect(form.where).toHaveValue(COMMON)
  await expect.soft(form.places).toBeHidden()
  await form.where.fill(COMMON)
  await expect(form.places).toBeVisible()
  const combobox = sheet(page).panel.getByRole("combobox", { name: "Where", exact: true })
  await expect.soft(combobox).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  const active = await form.where.getAttribute("aria-activedescendant")
  expect.soft(active, "the option the arrow keys are on").toBeTruthy()
  const on = active ? await page.locator(`[id="${active}"]`).textContent() : undefined
  expect.soft(offered.slice(1)).toContain(on)
  await page.keyboard.press("Enter")
  await expect.soft(form.where).toHaveValue(on ?? offered[2])
  await expect(form.exactly).toBeFocused()
})

test("an event's times default to the hour after next, today, and an end moved with its start keeps its length", async ({ page, fixture }) => {
  await page.clock.setFixedTime(todayAt("09:30"))
  const form = await opened(page, fixture.origin, PLACE)
  await expect(form.where).toHaveValue(PLACE)
  await expect(form.start()).toHaveValue("11:00")
  await expect(form.end()).toHaveValue("12:00")
  await form.start().fill("13:30")
  await expect(form.end()).toHaveValue("14:30")
})

test("[PIN-04] an event starting before now isn't posted, and the form says why", async ({ page, fixture }) => {
  await page.clock.setFixedTime(todayAt("09:30"))
  const asked = await posts(page)
  const form = await opened(page, fixture.origin, PLACE)
  await form.what.fill("Breakfast")
  // A start to come is posted, as ever
  await form.post.click()
  await expect.poll(() => asked).toHaveLength(1)
  await expect(form.problem).toBeVisible()
  await form.start().fill("07:00")
  await expect(form.end()).toHaveValue("08:00")
  await form.post.click()
  await expect(form.problem).toContainText(/past|already|earlier|before now/i)
  expect(asked).toHaveLength(1)
})

test("[PIN-04] an end before its start says it's the next day's, before it's posted", async ({ page, fixture }) => {
  await page.clock.setFixedTime(todayAt("09:30"))
  const asked = await posts(page)
  const form = await opened(page, fixture.origin, PLACE)
  await form.what.fill("Night shift")
  await form.start().fill("19:00")
  await form.end().fill("06:00")
  await expect(form.end()).toHaveValue("06:00")
  await expect(sheet(page).panel.getByText(/next day|tomorrow morning|\+1/i).first()).toBeVisible()
  // And what's posted ends the morning after it starts
  await form.post.click()
  await expect.poll(() => asked).toHaveLength(1)
  const [[{ times: [{ start, end }] }]] = asked as [[{ times: { start: number, end: number }[] }]]
  expect([start, end]).toEqual([todayAt("19:00"), atClock(addDays(localDay(Date.now()), 1), "06:00")])
})

test("[PIN-05] a time added after the first is a day after the first as it stands, whatever day and start were picked since the form opened", async ({ page, fixture }) => {
  await page.clock.setFixedTime(todayAt("09:30"))
  const today = localDay(Date.now())
  const form = await opened(page, fixture.origin, PLACE)
  // With the first as the form opened with it, the one added is tomorrow's, at the same time
  await form.another.click()
  await expect(form.day(1)).toHaveValue(addDays(today, 1))
  await expect(form.start(1)).toHaveValue("11:00")
  await page.getByRole("button", { name: "− Remove a time" }).click()
  await form.tomorrow().click()
  await form.start().fill("19:00")
  await expect(form.day()).toHaveValue(addDays(today, 1))
  await form.another.click()
  await expect(form.start(1)).toBeVisible()
  expect([await form.day(1).inputValue(), await form.start(1).inputValue()]).toEqual([addDays(today, 2), "19:00"])
})

test("[PIN-05] two times the same aren't posted", async ({ page, fixture }) => {
  await page.clock.setFixedTime(todayAt("09:30"))
  const asked = await posts(page)
  const form = await opened(page, fixture.origin, PLACE)
  await form.what.fill("Twice")
  await form.another.click()
  await form.post.click()
  await expect.poll(() => asked).toHaveLength(1)
  // The second made the first's own day and time
  await form.day(1).fill(await form.day().inputValue())
  await form.start(1).fill(await form.start().inputValue())
  await form.end(1).fill(await form.end().inputValue())
  await form.post.click()
  await expect(form.problem).toContainText(/same|twice|differ/i)
  expect(asked).toHaveLength(1)
})

test("[PIN-06] each day and time chip is one stop of the Tab key, and what's pressed is a button", async ({ page, fixture, browserName }) => {
  // Safari's Tab takes other stops than a keyboard's elsewhere, and its pickers' fields are its own
  test.skip(browserName !== "chromium", "PIN-06 is Chromium's: the stops of its date and time fields")
  const form = await opened(page, fixture.origin, PLACE)
  await form.tomorrow().focus()
  await expect(form.tomorrow()).toBeFocused()
  // Only buttons say they're pressed
  expect.soft(await sheet(page).panel.locator("[aria-pressed]").evaluateAll(all => all.filter(element => !element.matches("button, [role=button]")).length)).toBe(0)
  // Tomorrow, then Other day, Start, and End: three more stops
  for (const stop of [form.day(), form.start(), form.end()]) {
    await page.keyboard.press("Tab")
    await expect(stop).toBeFocused()
  }
  await page.keyboard.press("Tab")
  await expect(form.another).toBeFocused()
})

test(`a title takes ${SHORT} characters and no more`, async ({ page, fixture }) => {
  const form = await opened(page, fixture.origin, PLACE)
  await form.what.pressSequentially("x".repeat(SHORT + 5))
  await expect(form.what).toHaveValue("x".repeat(SHORT))
})

test("[PIN-12] a title at its limit says so, or how many characters are left", async ({ page, fixture }) => {
  const form = await opened(page, fixture.origin, PLACE)
  await form.what.pressSequentially("x".repeat(SHORT + 5))
  await expect(form.what).toHaveValue("x".repeat(SHORT))
  await expect(sheet(page).panel.getByText(new RegExp(`\\b0 (characters? )?left|${SHORT} characters|${SHORT}\\s*/\\s*${SHORT}|at most ${SHORT}|too long`, "i")).first()).toBeVisible()
})
