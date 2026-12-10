// Time as the pages say it, and the usage question: a span crossing midnight, a reader whose English keeps a 24-hour
// clock, a phone whose clock is wrong, and the prompt a first visit is asked by, where it sits, and how it's
// answered without a pointer. Events are the build's own, placed, as of now (support/data.mts), so no date is written
// here; service workers are blocked, so each page is answered by its routes

import { open, startFixture } from "../fixture.mts"
import { expect, phone, routed, skewClock, test } from "../support/contexts.mts"
import { search, sheet } from "../support/app.mts"
import { patternOf, shiftedEvents } from "../support/data.mts"
import { urlOf } from "../../../src/map/link.mts"
import { HOUR, addDays, atClock, localDay } from "../../../src/shared/time.mts"

test.use({ ...phone, serviceWorkers: "block" })

const MINUTE = 60_000

/** The build's first placed event that's no game, as of now, from one moment to another */
const eventAt = (now: number, start: number, end: number) => {
  const shifted = shiftedEvents(now)
  const event = shifted.events.find(({ game, place }) => !game && place)
  return event && { data: { ...shifted, events: [{ ...event, start, end }] }, event: { ...event, start, end } }
}

/** The prompt a first visit is asked by, and its answers */
const prompt = (page: import("@playwright/test").Page) => {
  const asked = page.getByRole("complementary", { name: "Usage stats" })
  return { asked, no: asked.getByRole("button", { name: "No" }), ok: asked.getByRole("button", { name: "Ok" }), details: asked.getByRole("link", { name: "See details" }) }
}

/** What the page remembers of the usage question's answer, or null before one */
const choice = (page: import("@playwright/test").Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("usage") ?? "null") as string | null)

test("[SHELL-04] an event from before midnight to after it says its hours alone, with no dates, as one within a day does", async ({ page, fixture }) => {
  const noon = atClock(localDay(Date.now()), "12:00")
  await page.clock.setFixedTime(noon)
  const across = eventAt(noon, atClock(localDay(noon), "23:43"), atClock(addDays(localDay(noon), 1), "00:06"))
  test.skip(!across, "the build has no placed event that's no game")
  await routed(page, patternOf("events"), route => route.fulfill({ json: across!.data }))
  await open(page, fixture.origin, urlOf({ kind: "event", id: across!.event.id }))
  // What already holds: the event's page opens, and says when it starts by Durham's clock
  await expect(sheet(page).heading).toHaveText(across!.event.title)
  const when = sheet(page).panel.getByText(/^Today .*11:43/)
  await expect(when).toBeVisible()
  // The dash between thin spaces, as Intl writes a span within a day
  await expect(when).toHaveText(/^Today 11:43\sPM\s–\s12:06\sAM$/)
})

test.describe("for a reader whose English keeps a 24-hour clock", () => {
  test.use({ locale: "en-GB" })

  test("[SHELL-05] a time alone reads with its hour as the span beside it does, both of two digits", async ({ page, fixture }) => {
    const noon = atClock(localDay(Date.now()), "12:00")
    await page.clock.setFixedTime(noon)
    const tomorrow = addDays(localDay(noon), 1)
    const morning = eventAt(noon, atClock(tomorrow, "09:40"), atClock(tomorrow, "11:00"))
    test.skip(!morning, "the build has no placed event that's no game")
    await routed(page, patternOf("events"), route => route.fulfill({ json: morning!.data }))

    // What already holds: the event's own page says its span on a 24-hour clock, each hour of two digits
    await open(page, fixture.origin, urlOf({ kind: "event", id: morning!.event.id }))
    await expect(sheet(page).heading).toHaveText(morning!.event.title)
    await expect(sheet(page).panel).toContainText(/09:40\s?–\s?11:00/)

    // When to leave for it is a time alone, of an hour before ten
    const leave = sheet(page).panel.getByRole("button", { name: /^Directions/ })
    await expect(leave).toContainText(/leave \d{1,2}:\d\d/)
    await expect(leave).toContainText(/leave 0\d:\d\d/)
  })
})

test("[SHELL-07] a phone whose clock is ten minutes slow is told so, as every departure it shows is off by as much", async ({ page, context, fixture }) => {
  test.fail()
  await skewClock(context, -10 * MINUTE)
  await open(page, fixture.origin)
  // What already holds: the page opens and reads the phone's own clock, which the site's server's answers disagree with
  await expect(search(page).field).toBeVisible()
  const [phoneNow, served] = await page.evaluate(async () => [Date.now(), Date.parse((await fetch("/map/", { cache: "no-store" })).headers.get("date")!)])
  expect(served - phoneNow).toBeGreaterThan(9 * MINUTE)
  expect(served - phoneNow).toBeLessThan(HOUR)
  await expect(page.getByText(/\bclock\b.*\b(off|wrong|slow|behind|ahead|fast)\b/i).first()).toBeVisible()
})

test.describe("a first visit, not yet asked", () => {
  test("is asked on the map, and No is remembered and takes the question away", async ({ page, fixture }) => {
    await page.goto(`${fixture.origin}/map/`)
    const { asked, no } = prompt(page)
    await expect(asked).toBeVisible()
    expect(await choice(page)).toBeNull()
    await no.click()
    await expect(asked).toBeHidden()
    expect(await choice(page)).toBe("no")
  })

  test("[SHELL-06] See details leads to the setting it's about, in sight and tappable, not under the question", async ({ persistentContext, fixture }) => {
    // Two pages one after the other, so in a context that keeps what the first wrote
    const page = persistentContext.pages()[0]
    await page.goto(`${fixture.origin}/map/`)
    const { asked, details } = prompt(page)
    await details.click()
    // The front door opens at its setting, which asks the question in full, so the prompt steps aside while it's open
    await expect(page).toHaveURL(`${fixture.origin}/#usage`)
    const setting = page.getByLabel("Share usage stats")
    await expect(setting).toBeVisible()
    await expect(asked).toBeHidden()
    expect(await choice(page)).toBeNull()
    await setting.scrollIntoViewIfNeeded()
    const hit = await setting.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect()
      const at = document.elementFromPoint(left + width / 2, top + height / 2)
      return at === element || element.contains(at) || at?.closest("label")?.contains(element) === true
    })
    expect(hit, "the setting's middle is the setting, not something over it").toBe(true)
  })

  test("[SHELL-09] Escape answers the question No, as it dismisses anything laid over a page", async ({ page, fixture }) => {
    await page.goto(`${fixture.origin}/map/`)
    const { asked } = prompt(page)
    await expect(asked).toBeVisible()
    await expect(search(page).field).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(asked).toBeHidden({ timeout: 3000 })
    expect(await choice(page)).toBe("no")
  })

  test("[SHELL-09] the question's answers are reached within ten presses of Tab from the page's start", async ({ page, fixture, browserName }) => {
    await page.goto(`${fixture.origin}/map/`)
    const { asked, no } = prompt(page)
    await expect(asked).toBeVisible()
    await expect(search(page).field).toBeVisible()
    // Safari's Tab passes links and buttons by unless Option is held; this is its Tab that doesn't
    const tab = browserName === "webkit" ? "Alt+Tab" : "Tab"
    const focused = () => page.evaluate(() => document.activeElement?.closest("[aria-label='Usage stats']") !== null && document.activeElement !== document.body)
    // What already holds: the answers can take focus, and Tab moves it from the page's start
    expect(await no.evaluate((button: HTMLButtonElement) => button.tabIndex >= 0 && !button.disabled)).toBe(true)
    await page.keyboard.press(tab)
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true)
    let presses = 1
    for (; presses < 10 && !await focused(); presses++)
      await page.keyboard.press(tab)
    expect(await focused(), `the question's answers after ${presses} presses`).toBe(true)
  })
})

test("[SHELL-10] after No, on the origin that sends usage stats, PostHog's code is never asked for", async ({ page }) => {
  test.fail()
  const fixture = await startFixture(process.env.NOTUNH_DIST!, { isUsageOrigin: true })
  try {
    const isPostHog = (path: string) => /\/assets\/(posthog-js|module\.slim|extension-bundles|exception-autocapture|web-vitals)-/.test(path)
    await open(page, fixture.origin)
    await expect(search(page).field).toBeVisible()
    // What already holds: the answer is No, and the page's own code was asked for
    expect(await choice(page)).toBe("no")
    expect(fixture.requests.some(path => /\/assets\/map\/index-[\w-]+\.js$/.test(path))).toBe(true)
    await page.waitForLoadState("networkidle")
    expect(fixture.requests.filter(isPostHog)).toEqual([])
  }
  finally {
    await fixture.close()
  }
})
