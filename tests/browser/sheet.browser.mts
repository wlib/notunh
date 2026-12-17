// The map's sheet on a phone holds still: searching lays its suggestions over the week without taking it away or
// changing the sheet's size, and the sheet keeps its height from page to page, Directions and Back included, unless
// it's dragged. A trip's ends are marked only on its directions. A page opens at once, and Back, the sheet's or the
// browser's, returns to the list it was opened from scrolled as it was; so does a swipe to the right, which the page
// follows. Today leads with the dining halls while one is serving or about to, each opening its menu. The camera
// following only the page shown is tested in tests/map/camera.test.mts and page.test.mts, as the fixtures' map never
// loads, having no tiles

import { test as base, expect, devices, type Page } from "@playwright/test"
import { type Day, addDays, atClock, localDay, weekday } from "../../src/shared/time.mts"
import { spansOn, wallDate } from "../../src/dining/hours.mts"
import { type Fixture, open, shoot, startFixture } from "./fixture.mts"
import { routeMenus } from "./support/data.mts"

const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!)
    await use(fixture)
    await fixture.close()
  }
})

// A phone, with every other origin, like Umo and the map's tiles, out of reach
const { defaultBrowserType, ...phone } = devices["iPhone 13"]
test.use({ ...phone, viewport: { width: 390, height: 844 }, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" }, timezoneId: "America/New_York" })

/** An event today at Huddleston Hall, an hour from now, which the map lists and has a page for */
const HONORS = "test:honors-drop-in"

const withEvent = (page: Page, now: number) =>
  page.route(/\/assets\/events-[\w-]+\.json$/, route => route.fulfill({ json: {
    fetched: now,
    events: [{ id: HONORS, title: "Honors Drop In Advising", start: now - 600_000, end: now + 3_600_000, place: "Huddleston Hall", where: "Huddleston Hall", source: "25live", url: "https://example.com/" }]
  } }))

/** A long list of events at Huddleston Hall, every three hours for three weeks from two hours on, "Event 0" first */
const withWeeks = (page: Page, now: number) =>
  page.route(/\/assets\/events-[\w-]+\.json$/, route => route.fulfill({ json: {
    fetched: now,
    events: Array.from({ length: 168 }, (_, i) => ({
      id: `test:event-${i}`, title: `Event ${i}`, start: now + (2 + i * 3) * 3_600_000, end: now + (3 + i * 3) * 3_600_000,
      place: "Huddleston Hall", where: "Huddleston Hall", source: "25live", url: "https://example.com/"
    }))
  } }))

/** How much of the screen the sheet covers, once it's still */
const sheetHeight = async (page: Page) => {
  await page.waitForFunction(() => !document.querySelector(".panel")!.classList.contains("moving"))
  return page.evaluate(() => Math.round(innerHeight - document.querySelector(".panel")!.getBoundingClientRect().top))
}

/** How far down the sheet's content is scrolled, once it's still */
const scrollOf = async (page: Page) => {
  await page.waitForFunction(() => !document.querySelector(".panel")!.classList.contains("moving"))
  return scrollNow(page)
}

/** How far down the sheet's content is scrolled this instant, mid-drag included */
const scrollNow = (page: Page) =>
  page.evaluate(() => Math.round(document.querySelector(".panel-body")!.scrollTop))

/** Two frames on, by when the sheet has heard of anything that moved it or its content, as it hears of a finger */
const framesOn = (page: Page) =>
  page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

/** Scrolls the sheet's content so the row given is in its middle, and says how far down that is */
const scrollToRow = async (page: Page, row: ReturnType<Page["locator"]>) => {
  await row.evaluate(element => element.scrollIntoView({ block: "center" }))
  await framesOn(page)
  return scrollOf(page)
}

/** That the sheet is still the height given once it has heard of whatever might have moved it */
const holds = async (page: Page, height: number) => {
  await framesOn(page)
  expect(await sheetHeight(page)).toBe(height)
}

test("searching lays suggestions over the week, keeping the sheet's size, and clearing it brings the week back as it was", async ({ page, fixture }) => {
  await withEvent(page, Date.now())
  await open(page, fixture.origin, "/map/")
  const search = page.getByPlaceholder("Search campus")
  const week = page.locator(".agenda")
  await expect(page.getByRole("list", { name: "Now" })).toContainText("Honors Drop In Advising")
  const height = await sheetHeight(page)

  // Focus alone changes nothing
  await search.tap()
  await expect(week).toBeVisible()
  await expect(page.locator(".suggested")).toHaveCount(0)
  await holds(page, height)

  // Typing lays the suggestions over the week, which stays, unreachable beneath them
  await search.fill("Kingsbury")
  await expect(page.getByRole("option", { name: "Kingsbury Hall", exact: true })).toBeVisible()
  await expect(week).toHaveAttribute("inert", "")
  await expect(week.getByText("Honors Drop In Advising")).toBeAttached()
  await holds(page, height)

  // Cleared, the week's back, as it was
  await search.fill("")
  await expect(page.locator(".suggested")).toHaveCount(0)
  await expect(week).not.toHaveAttribute("inert", "")
  await expect(page.getByRole("list", { name: "Now" })).toContainText("Honors Drop In Advising")
  await holds(page, height)

  // The keyboard put away, what's typed and its suggestions stay, to be read with the room that leaves
  await search.fill("Kings")
  await search.blur()
  await expect(page.getByRole("option", { name: "Kingsbury Hall", exact: true })).toBeVisible()
  await expect(search).toHaveValue("Kings")
  await holds(page, height)

  // Escape puts them away
  await search.focus()
  await page.keyboard.press("Escape")
  await expect(week).toBeVisible()
  await expect(search).toHaveValue("")
  await holds(page, height)
})

/** This week's Tuesday at a time of day, a weekday both halls usually open, which the build's menus are moved to */
const tuesday = (time: string) =>
  atClock(addDays(localDay(Date.now()), 1 - weekday(localDay(Date.now()))), time)

/** A wall clock's minute of a day as the pages say it, "7:15 AM", whatever space the engine puts before its AM or PM */
const clockOf = (day: Day, minute: number) =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(wallDate({ day, minute })).replace(/\s/g, "\\s")

// A route answers only where no service worker does
test.describe(() => {
  test.use({ serviceWorkers: "block" })

  test("Today leads with the halls serving, each opening its menu, says which open soon, and steps aside for the night", async ({ page, fixture }) => {
    // The build's menus, moved so their first day is this Tuesday and their second the day after, whatever the day this
    // runs or the build, the fixtures' or the night's
    const menus = await routeMenus(page, tuesday("12:00"))
    const today = localDay(tuesday("12:00"))
    const tomorrow = addDays(today, 1)
    test.skip(menus?.halls.length !== 2 || !menus.halls.every(({ id }) => menus.days[id]?.[today] && menus.days[id]?.[tomorrow]), "the build has no menus of two halls on two days running")
    const [first] = menus!.halls
    const spans = (day: Day) => spansOn(menus!.hours[first.id], day, () => true)!
    const opens = clockOf(tomorrow, Math.min(...menus!.halls.map(({ id }) => spansOn(menus!.hours[id], tomorrow, () => true)![0][0])))

    await page.clock.setFixedTime(tuesday("12:00"))
    await open(page, fixture.origin, "/map/")
    const dining = page.getByRole("region", { name: "Today" }).getByRole("list", { name: "Dining" })
    const hall = dining.getByRole("link", { name: new RegExp(first.name) })
    await expect(dining.getByRole("link")).toHaveCount(2)
    await expect(hall).toContainText(new RegExp(`Open until ${clockOf(today, spans(today)[0][1])}`))
    await expect(hall).toContainText(/Lunch \S/)
    await shoot(page, "dining-open")

    // Searching for food finds each hall's menu too
    await page.getByPlaceholder("Search campus").fill("lunch")
    await expect(page.getByRole("region", { name: "Dining" }).getByRole("link")).toHaveCount(2)
    // A name that merely starts with a food word, like Eaton House, finds none
    await page.getByPlaceholder("Search campus").fill("eaton")
    await expect(page.getByRole("region", { name: "Dining" })).toHaveCount(0)
    await page.getByPlaceholder("Search campus").fill("")

    await hall.tap()
    await expect(page).toHaveURL(new RegExp(`/dining/\\?hall=${first.id}$`))
    await expect(page.locator(".stations .station").first()).toBeVisible()

    await page.clock.setFixedTime(tuesday("06:30"))
    await page.goto(`${fixture.origin}/map/`)
    await expect(dining.getByRole("link")).toHaveCount(2)
    await expect(hall).toContainText(new RegExp(`Opens ${clockOf(today, spans(today)[0][0])}`))
    await shoot(page, "dining-soon")

    await page.clock.setFixedTime(tuesday("22:30"))
    await page.reload()
    await expect(page.getByRole("list", { name: "Campus" }).getByRole("button", { name: /^Dining/ })).toContainText(new RegExp(`Closed · \\S+ opens tomorrow ${opens}`))
    await expect(dining).toHaveCount(0)
    await shoot(page, "dining-closed")
    // Where Campus says when the next opens
    await page.getByRole("list", { name: "Campus" }).scrollIntoViewIfNeeded()
    await shoot(page, "dining-closed-campus")
  })
})

test("the sheet keeps its height through Directions and Back, from home and from a place, and a drag's height after", async ({ page, fixture }) => {
  // Five map pages in one, which Chromium draws in software alongside the other tests
  test.slow()
  await open(page, fixture.origin, "/map/")
  const half = await sheetHeight(page)
  const back = page.locator(".back")

  await page.getByRole("button", { name: "Directions", exact: true }).tap()
  await expect(page.getByPlaceholder("Where to?")).toBeVisible()
  await holds(page, half)
  await back.tap()
  await holds(page, half)

  await page.goto(fixture.origin + "/map/place/Kingsbury+Hall")
  await holds(page, half)
  await page.locator(".view-actions").getByRole("button", { name: "Directions" }).tap()
  await expect(page.getByPlaceholder("Where to?")).toHaveValue("Kingsbury Hall")
  await holds(page, half)
  await back.tap()
  await expect(page.getByRole("heading", { name: "Kingsbury Hall" })).toBeVisible()
  await holds(page, half)
  await back.tap()
  await holds(page, half)

  // Dragged up by its grabber, it stays that tall from page to page
  const grabber = (await page.locator(".grabber").boundingBox())!
  await page.mouse.move(grabber.x + grabber.width / 2, grabber.y + grabber.height / 2)
  await page.mouse.down()
  await page.mouse.move(grabber.x + grabber.width / 2, 120, { steps: 8 })
  await page.mouse.up()
  const tall = await sheetHeight(page)
  expect(tall).toBeGreaterThan(half + 100)
  await page.getByRole("button", { name: "Directions", exact: true }).tap()
  await holds(page, tall)
  await back.tap()
  await holds(page, tall)
})

test("an event's row opens its page at once: never loading, the home beneath it untouched, and only the page's own dates made", async ({ page, fixture }) => {
  await withWeeks(page, Date.now())
  // A place's week, the longest list of events there is
  await open(page, fixture.origin, "/map/place/Huddleston+Hall")
  const row = page.locator(".view").getByRole("button", { name: /Event 30\b/ }).first()
  await expect(row).toBeVisible()
  await row.scrollIntoViewIfNeeded()

  // What the page costs, from the tap to the frame after its heading is in: whether the view ever said it was loading
  // the event it was opened from, what changed in the week, and the dates made anywhere in the sheet. Once, a page
  // waited on "Loading the event…" while the week's rows and their hundred and more dates were all made again
  type Watched = { loading: boolean, weekChanged: number, datesMade: number }
  await page.evaluate(() => void Object.assign(window, { watched: new Promise<Watched>(resolve => {
    let loading = false
    let weekChanged = 0
    let datesMade = 0
    new MutationObserver(records => weekChanged += records.length).observe(document.querySelector(".agenda")!, { childList: true, subtree: true, characterData: true })
    const shown = new MutationObserver(records => {
      for (const { addedNodes } of records)
        for (const node of addedNodes)
          if (node instanceof Element)
            datesMade += node.querySelectorAll("bruh-date-time").length + (node.matches("bruh-date-time") ? 1 : 0)
      loading ||= document.querySelector(".view")?.textContent?.includes("Loading") ?? false
      if (document.querySelector(".view h1")?.textContent === "Event 30") {
        shown.disconnect()
        requestAnimationFrame(() => resolve({ loading, weekChanged, datesMade }))
      }
    })
    shown.observe(document.querySelector(".panel")!, { childList: true, subtree: true })
  }) }))
  await row.tap()
  const { loading, weekChanged, datesMade } = await page.evaluate(() => (window as unknown as { watched: Promise<Watched> }).watched)
  expect(loading).toBe(false)
  expect(weekChanged).toBe(0)
  // The page says when the event is, in a date or two of its own
  expect(datesMade).toBeGreaterThan(0)
  expect(datesMade).toBeLessThan(10)
  await expect(page.getByRole("heading", { name: "Event 30" })).toBeVisible()
})

test("Back, the sheet's or the browser's, returns to a place's events scrolled as they were left, and Forward and Back again each where it was", async ({ page, fixture }) => {
  test.slow()
  await withWeeks(page, Date.now())
  await open(page, fixture.origin, "/map/place/Huddleston+Hall")
  const back = page.locator(".back")
  const later = page.locator(".view").getByRole("button", { name: /Event 15\b/ }).first()
  await expect(later).toBeVisible()
  await later.tap()
  await expect(page.getByRole("heading", { name: "Event 15" })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("heading", { name: "Huddleston Hall" })).toBeVisible()
  const scrolled = await scrollToRow(page, later)
  await later.tap()
  await page.goBack()
  await page.goForward()
  await expect(page.getByRole("heading", { name: "Event 15" })).toBeVisible()
  await page.goBack()
  await expect(later).toBeVisible()
  // Put back a moment after the page is drawn, so asked until it is
  await expect.poll(() => scrollOf(page)).toBe(scrolled)

  // A place's page, opened from an event's, and made anew as Back returns to it
  await later.tap()
  await page.locator(".lines").getByRole("button", { name: /Huddleston Hall/ }).tap()
  const there = page.locator(".view").getByRole("button", { name: /Event 15\b/ }).first()
  for (const leave of [() => back.tap(), () => page.goBack()]) {
    const scrolled = await scrollToRow(page, there)
    expect(scrolled).toBeGreaterThan(300)
    await there.tap()
    await expect(page.getByRole("heading", { name: "Event 15" })).toBeVisible()
    await leave()
    await expect(page.getByRole("heading", { name: "Huddleston Hall" })).toBeVisible()
    await expect.poll(() => scrollOf(page)).toBe(scrolled)
  }
})

test("a scroll of the content, smooth or at once, carries on to where it was going as the content grows under it", async ({ page, fixture }) => {
  await withWeeks(page, Date.now())
  await open(page, fixture.origin, "/map/place/Huddleston+Hall")
  await expect(page.locator(".view").getByRole("button", { name: /Event 15\b/ }).first()).toBeVisible()
  /** Scrolls the content to 600 px down, growing it by a row's height every 20 ms for half a second, till it's grown */
  const scrollGrowing = (behavior: ScrollBehavior) =>
    page.evaluate(behavior => new Promise<void>(resolve => {
      const body = document.querySelector<HTMLElement>(".panel-body")!
      const content = document.querySelector(".panel-content")!
      body.scrollTo({ top: 0, behavior: "instant" })
      body.scrollTo({ top: 600, behavior })
      const growing = setInterval(() => content.append(Object.assign(document.createElement("div"), { style: "height: 48px" })), 20)
      setTimeout(() => resolve(clearInterval(growing)), 500)
    }), behavior)
  // Once the page has done with loading, which can hold WebKit's main thread, and its smooth scroll, a second or two
  await expect.poll(() => page.evaluate(() => new Promise<number>(resolve => {
    const asked = performance.now()
    setTimeout(() => resolve(performance.now() - asked), 20)
  })), { timeout: 15_000 }).toBeLessThan(250)
  await scrollGrowing("smooth")
  await expect.poll(() => scrollNow(page), { message: "a smooth scroll, not cut short", timeout: 10_000 }).toBe(600)
  await scrollGrowing("instant")
  await framesOn(page)
  expect(await scrollNow(page), "a scroll at once, not undone").toBe(600)
})

test("Back keeps the week fold expanded at the session that opened the detail page", async ({ page, fixture }) => {
  const now = Date.now()
  await page.clock.setFixedTime(now)
  const events = Array.from({ length: 20 }, (_, i) => ({
    id: `presence:club-${i}/meeting/${localDay(now)}`, title: `Club ${i} meeting`,
    start: now, end: now + 3_600_000, where: "MUB", source: "presence", url: ""
  }))
  await page.route(/\/assets\/events-[\w-]+\.json$/, route => route.fulfill({ json: { events, fetched: now } }))
  await open(page, fixture.origin, "/map/week")
  const fold = page.locator(".view details").filter({ has: page.locator("summary", { hasText: "Club meetings" }) })
  await fold.locator("summary").click()
  const session = fold.getByRole("button", { name: /Club 18 meeting/ }).first()
  const scrolled = await scrollToRow(page, session)
  expect(scrolled).toBeGreaterThan(0)
  await session.tap()
  await expect(page.getByRole("heading", { name: "Club 18 meeting" })).toBeVisible()
  await page.goBack()
  await expect(session).toBeVisible()
  expect(await scrollOf(page)).toBe(scrolled)
})

test("a trip's ends are marked on the map only while its directions are shown, though Back keeps the trip", async ({ page, fixture }) => {
  await open(page, fixture.origin, "/map/place/Kingsbury+Hall")
  const ends = page.locator(".maplibregl-marker:not(.focus-marker)")
  await page.locator(".view-actions").getByRole("button", { name: "Directions" }).tap()
  await expect(page.getByPlaceholder("Where to?")).toHaveValue("Kingsbury Hall")
  await expect(ends).toHaveCount(1)

  await page.locator(".back").tap()
  await expect(page.getByRole("heading", { name: "Kingsbury Hall" })).toBeVisible()
  await expect(ends).toHaveCount(0)
  await page.locator(".back").tap()
  await expect(ends).toHaveCount(0)

  // Directions again still has the trip, marked again
  await page.getByRole("button", { name: "Directions", exact: true }).tap()
  await expect(page.getByPlaceholder("Where to?")).toHaveValue("Kingsbury Hall")
  await expect(ends).toHaveCount(1)
})

test("a tap leaves the sheet as it is, and the page scrolled under it, as iOS does to show a field, goes straight back", async ({ page, fixture }) => {
  await open(page, fixture.origin, "/map/new")
  const height = await sheetHeight(page)
  const box = () => page.locator(".panel").evaluate(panel => getComputedStyle(panel).getPropertyValue("--sheet-max"))
  const before = await box()
  // Taps on a field's label and on a chip, which the sheet, having nothing to scroll, would take as the start of a drag
  await page.locator(".when-fields legend").first().tap()
  await page.getByRole("button", { name: "Tomorrow" }).first().tap()
  await expect(page.getByRole("button", { name: "Tomorrow" }).first()).toHaveAttribute("aria-pressed", "true")
  expect(await box()).toBe(before)
  await holds(page, height)

  // Made able to scroll, as iOS makes it for the keyboard
  await page.evaluate(() => {
    document.documentElement.style.overflow = "visible"
    document.body.style.blockSize = "200vh"
    scrollTo(0, 120)
  })
  await page.waitForFunction(() => scrollY === 0)
  await holds(page, height)
})

test("the sheet stands above the keyboard however iOS reports the viewport while it shows a field, its box on down behind it, and back down once it's gone", async ({ page, fixture }) => {
  await open(page, fixture.origin, "/map/")
  const search = page.getByPlaceholder("Search campus")
  await search.tap()
  const height = await sheetHeight(page)

  /**
   * The keyboard over the bottom px given, as iOS has it while it scrolls the page to show a field: the visual viewport
   * short of the layout viewport by that much, and innerHeight saying the same, as if it weren't there; and scrolled
   * down the layout viewport by some of it, as iOS leaves it
   */
  const keyboard = (covered: number, scrolled = 0) => page.evaluate(([covered, scrolled]) => {
    const shown = document.documentElement.clientHeight - covered
    Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => shown })
    Object.defineProperty(visualViewport!, "offsetTop", { configurable: true, get: () => scrolled })
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => shown })
    visualViewport!.dispatchEvent(new Event("resize"))
  }, [covered, scrolled])
  /**
   * Where the sheet's box ends and starts, and where the field typed in ends, once it's still: the box goes on down
   * behind the keyboard, for what iOS 26's Safari floats see-through above the keys, while what shows stands on the
   * visual viewport's bottom
   */
  const edges = async () => {
    await framesOn(page)
    await page.waitForFunction(() => !document.querySelector(".panel")!.classList.contains("moving"))
    return page.locator(".panel").evaluate(panel => {
      const { top, bottom } = panel.getBoundingClientRect()
      const field = document.activeElement!.getBoundingClientRect().bottom
      return { top: Math.round(top), bottom: Math.round(bottom), field: Math.round(field) }
    })
  }
  const screen = await page.evaluate(() => document.documentElement.clientHeight)

  await keyboard(300)
  const lifted = await edges()
  expect(lifted.bottom).toBe(screen)
  expect(lifted.top).toBe(screen - 300 - height)
  expect(lifted.field).toBeLessThanOrEqual(screen - 300)

  // The visual viewport scrolled down the app shows that much more of it above the keyboard
  await keyboard(300, 120)
  const scrolled = await edges()
  expect(scrolled.bottom).toBe(screen)
  expect(scrolled.top).toBe(screen - 180 - height)

  // The keyboard gone, the sheet's back at the bottom, as tall as it was
  await search.blur()
  await keyboard(0)
  expect((await edges()).bottom).toBe(screen)
  expect(await sheetHeight(page)).toBe(height)
})

/** Where the sheet is on screen this instant, mid-drag included */
const sheetNow = (page: Page) =>
  page.evaluate(() => Math.round(innerHeight - document.querySelector(".panel")!.getBoundingClientRect().top))

/** A finger's drag from one point straight down or up by some px, let go after resting a moment */
const drag = async (page: Page, x: number, y: number, by: number) => {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + by, { steps: 10 })
  await page.waitForTimeout(150)
  await page.mouse.up()
}

/**
 * A flick: one quick move, let go at once. A browser busy with the other tests may take long enough over it that it's
 * a slow release, which lands back where it was, so it's tried again until the sheet has moved
 */
const flick = async (page: Page, x: number, y: number, by: number) => {
  const from = await sheetHeight(page)
  for (let attempt = 0; attempt < 12; attempt++) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + by)
    await page.mouse.up()
    if (await sheetHeight(page) !== from)
      return
  }
}

/**
 * A finger on the screen: a real touch through CDP in Chromium, which the browser would scroll the content for unless
 * the sheet keeps it, and the mouse in WebKit, which makes no touches from script. Pressed at a point, moved in steps,
 * each step a function's chance to look, and lifted after resting a moment or at once
 */
const finger = async (page: Page, x: number, y: number, by: number, { steps = 10, rest = 150, onStep }: { steps?: number, rest?: number, onStep?: (step: number) => Promise<unknown> } = {}) => {
  const cdp = test.info().project.name === "chromium" ? await page.context().newCDPSession(page) : undefined
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number) =>
    cdp!.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: at }] })
  if (cdp)
    await touch("touchStart", y)
  else {
    await page.mouse.move(x, y)
    await page.mouse.down()
  }
  for (let step = 1; step <= steps; step++) {
    const at = y + by * step / steps
    await (cdp ? touch("touchMove", at) : page.mouse.move(x, at))
    await onStep?.(step)
  }
  if (rest)
    await page.waitForTimeout(rest)
  await (cdp ? touch("touchEnd", y + by) : page.mouse.up())
  if (cdp)
    await cdp.detach()
}

test("a pull up from half moves the sheet to tall and runs on into scrolling the content, and a pull down from in the content runs back to its top and on into lowering the sheet", async ({ page, fixture }) => {
  test.slow()
  await withWeeks(page, Date.now())
  // A place's week, the longest list of events there is
  await open(page, fixture.origin, "/map/place/Huddleston+Hall")
  await expect(page.locator(".view .row").first()).toBeVisible()
  const half = await sheetHeight(page)
  const tallest = await page.evaluate(() => document.querySelector("#app")!.clientHeight - 4 * parseFloat(getComputedStyle(document.documentElement).fontSize))
  const x = 195
  const grabber = page.locator(".grabber")
  const header = page.locator(".panel-header")
  const headerTop = async () => Math.round((await header.boundingBox())!.y)

  // Up from the content at half: the sheet first, the content still at its top, then at tall the content scrolls,
  // the grabber and header staying put above it throughout
  const seen: { height: number, scroll: number }[] = []
  await finger(page, x, 800, -700, { steps: 14, onStep: async () => seen.push({ height: await sheetNow(page), scroll: await scrollNow(page) }) })
  const rising = seen.filter(({ height }) => height < tallest - 1)
  expect(rising.length).toBeGreaterThan(3)
  for (const { scroll } of rising)
    expect(scroll).toBe(0)
  for (let i = 1; i < seen.length; i++) {
    expect(seen[i].height).toBeGreaterThanOrEqual(seen[i - 1].height)
    expect(seen[i].scroll).toBeGreaterThanOrEqual(seen[i - 1].scroll)
  }
  const tall = await sheetHeight(page)
  expect(tall).toBeGreaterThan(half + 100)
  const scrolled = await scrollOf(page)
  expect(scrolled).toBeGreaterThan(200)
  expect(await headerTop()).toBeLessThan(120)
  await expect(grabber).toBeInViewport()

  // Down from in the content at tall: the content back to its top, the sheet tall throughout, then the sheet down
  const fell: { height: number, scroll: number }[] = []
  await finger(page, x, 300, 500, { steps: 14, onStep: async () => fell.push({ height: await sheetNow(page), scroll: await scrollNow(page) }) })
  const scrolling = fell.filter(({ scroll }) => scroll > 0)
  expect(scrolling.length).toBeGreaterThan(2)
  for (const { height } of scrolling)
    expect(height).toBe(tall)
  const lowering = fell.filter(({ height }) => height < tall - 1)
  expect(lowering.length).toBeGreaterThan(2)
  for (const { scroll } of lowering)
    expect(scroll).toBe(0)
  await holds(page, half)
  expect(await scrollOf(page)).toBe(0)

  // Scrolled down at half, the grabber and header haven't moved, a pull down is the sheet's still, and the content
  // keeps its place until it's lowered
  const top = await headerTop()
  await page.locator(".panel-body").evaluate(element => element.scrollTop = 300)
  await framesOn(page)
  expect(await headerTop()).toBe(top)
  await expect(grabber).toBeInViewport()
  let midway = 0
  await finger(page, x, 700, 120, { onStep: async step => { if (step === 10) midway = await scrollNow(page) } })
  expect(midway).toBe(300)
  await holds(page, half)
})

test("a pull down on content still coasting from the browser's own scroll is the browser's too, and once it has settled, the sheet's", async ({ page, fixture }) => {
  test.skip(test.info().project.name === "webkit", "WebKit makes no touches from script, and a mouse scrolls nothing by dragging")
  await withWeeks(page, Date.now())
  await open(page, fixture.origin, "/map/place/Huddleston+Hall")
  await expect(page.locator(".view .row").first()).toBeVisible()
  const half = await sheetHeight(page)
  const isDragging = () => page.locator(".panel").evaluate(panel => panel.classList.contains("dragging"))
  await finger(page, 195, 650, -500)
  const tall = await sheetHeight(page)
  expect(tall).toBeGreaterThan(half + 100)

  // Scrolled by the browser at tall, then pulled back down at once
  await finger(page, 195, 650, -250, { rest: 0 })
  const was = await scrollOf(page)
  expect(was).toBeGreaterThan(100)
  const dragged: boolean[] = []
  await finger(page, 195, 300, 80, { onStep: async () => dragged.push(await isDragging()) })
  expect(dragged).not.toContain(true)
  expect(await scrollOf(page)).toBeLessThan(was)
  await holds(page, tall)

  // Settled, a pull down takes it to its top, and the sheet down after
  await page.waitForTimeout(700)
  await finger(page, 195, 150, 60, { onStep: async step => step === 5 && expect(await isDragging()).toBe(true) })
})

test("a flick down on the content at its top lowers the sheet, and at tall a pull up is the content's own scroll", async ({ page, fixture }) => {
  test.slow()
  await withWeeks(page, Date.now())
  // A place's week, the longest list of events there is
  await open(page, fixture.origin, "/map/place/Huddleston+Hall")
  const panel = page.locator(".panel")
  await expect(page.locator(".view .row").first()).toBeVisible()
  const half = await sheetHeight(page)
  const x = 195

  // Flicked down from the top, it comes down one detent
  for (let attempt = 0; attempt < 12 && await sheetHeight(page) === half; attempt++)
    await finger(page, x, 650, 120, { steps: 2, rest: 0 })
  await expect(panel).toHaveClass(/lowered/)
  expect(await scrollOf(page)).toBe(0)
  await page.locator(".grabber").tap()
  await holds(page, half)

  // At tall, with more to show, a pull up on the content scrolls it: real touches alone scroll in Chromium, and
  // WebKit makes none from script
  const grabber = (await page.locator(".grabber").boundingBox())!
  await finger(page, grabber.x + grabber.width / 2, grabber.y + grabber.height / 2, -(844 - half) * 0.8)
  const tall = await sheetHeight(page)
  expect(tall).toBeGreaterThan(half + 100)
  if (test.info().project.name === "chromium") {
    await finger(page, x, 700, -300)
    await holds(page, tall)
    expect(await scrollOf(page)).toBeGreaterThan(100)
  }

  // Whose a touch is, its first move decides, and the browser is kept from scrolling only for one that's the
  // sheet's: at tall, a pull up with more to show is the content's, and a pull down or a sideways move is not kept.
  // WebKit makes no Touch from script, so Chromium alone checks
  if (test.info().project.name !== "chromium")
    return
  const prevented = (dx: number, dy: number, y = 500) => page.evaluate(({ x, y, dx, dy }) => {
    const target = document.elementFromPoint(x, y)!
    const touch = (clientX: number, clientY: number) => new Touch({ identifier: 1, target, clientX, clientY })
    const fire = (type: string, clientX: number, clientY: number) => {
      const event = new TouchEvent(type, { touches: [touch(clientX, clientY)], changedTouches: [touch(clientX, clientY)], bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    target.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 9, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, bubbles: true }))
    fire("touchstart", x, y)
    const isPrevented = fire("touchmove", x + dx, y + dy)
    target.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 9, pointerType: "touch", bubbles: true }))
    fire("touchend", x + dx, y + dy)
    return isPrevented
  }, { x, y, dx, dy })
  expect(await prevented(0, -3)).toBe(false)
  // Right after one, the content may be coasting still, so a pull down isn't kept either till it's settled
  expect(await prevented(0, 3)).toBe(false)
  await page.waitForTimeout(700)
  expect(await prevented(0, 3)).toBe(true)
  // A move to the right on a page is its swipe back's, never the content's scroll
  expect(await prevented(8, 3)).toBe(true)
  await holds(page, tall)
  // Below tall, either way is the sheet's
  await page.locator(".grabber").tap()
  await page.locator(".grabber").tap()
  await holds(page, half)
  expect(await prevented(0, -3)).toBe(true)
  expect(await prevented(0, 3)).toBe(true)
  await holds(page, half)
  // Scrolled there too, and right after a sideways move left to the content, which coasting at tall alone would be;
  // lower down, as the handle and the header are where the touches above were
  await page.locator(".panel-body").evaluate(element => element.scrollTop = 300)
  await framesOn(page)
  expect(await prevented(-8, 1, 700)).toBe(false)
  expect(await prevented(0, 3, 700)).toBe(true)
  expect(await prevented(-8, 1, 700)).toBe(false)
  expect(await prevented(0, -3, 700)).toBe(true)
  await holds(page, half)
})

test("a finger dragging up or down from the search moves the sheet and opens no keyboard, at any height, and a tap on it still does", async ({ page, fixture }) => {
  test.skip(test.info().project.name === "webkit", "WebKit makes no touches from script, and a mouse opens a field as it's pressed")
  await open(page, fixture.origin, "/map/")
  const half = await sheetHeight(page)
  const field = page.getByPlaceholder("Search campus")
  const from = async () => {
    const { x, y, width, height } = (await field.boundingBox())!
    return [x + width / 2, y + height / 2] as const
  }
  const isTyping = () => field.evaluate(element => element === document.activeElement)

  await finger(page, ...await from(), 250)
  expect(await sheetHeight(page)).toBeLessThan(half - 150)
  expect(await isTyping()).toBe(false)
  await finger(page, ...await from(), -250)
  await holds(page, half)
  await finger(page, ...await from(), -420)
  expect(await sheetHeight(page)).toBeGreaterThan(half + 100)
  expect(await isTyping()).toBe(false)

  // Nor does the pull run on into the content at tall, as one from in the content does
  expect(await scrollOf(page)).toBe(0)
  await finger(page, ...await from(), -60)
  expect(await scrollOf(page)).toBe(0)

  const tall = await sheetHeight(page)
  await field.tap()
  expect(await isTyping()).toBe(true)
  // Being typed in, it moves the sheet just the same, never the content, and lowered, it's typed in no more
  await finger(page, ...await from(), -60)
  await holds(page, tall)
  expect(await scrollOf(page)).toBe(0)
  expect(await isTyping()).toBe(true)
  await finger(page, ...await from(), tall - 60, { steps: 20 })
  expect(await sheetHeight(page)).toBeLessThan(half - 150)
  expect(await isTyping()).toBe(false)

  // Nor once lowered by a tap on the handle
  await field.tap()
  expect(await isTyping()).toBe(true)
  await holds(page, half)
  await page.locator(".grabber").tap({ position: { x: 195, y: 8 } })
  await expect.poll(isTyping).toBe(false)
  expect(await sheetHeight(page)).toBeLessThan(half - 150)
})

test("the content starts under the handle and the header, and what scrolls beneath them is blurred, out of a finger's reach, and brought back out as it takes focus", async ({ page, fixture }) => {
  await withWeeks(page, Date.now())
  /** Where the handle and the header end, where the content starts, and what a finger at the header's far end touches */
  const head = () => page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
    const grabber = rect(".grabber")
    return {
      under:   Math.max(grabber.bottom, rect(".panel-header").bottom),
      content: rect(".panel-content").top,
      touched: document.elementFromPoint(grabber.right - 24, grabber.bottom - 2)?.className
    }
  })
  // Each with a button at its content's top, as Playwright's WebKit brings no field into sight as it takes focus
  for (const [path, first] of [["/map/", page.locator(".search-row").getByRole("button").first()], ["/map/place/Huddleston+Hall", page.locator(".view").getByRole("button").first()]] as const) {
    await open(page, fixture.origin, path)
    await expect(first).toBeVisible()
    await sheetHeight(page)
    const { under, content } = await head()
    expect(content).toBeGreaterThanOrEqual(under - 0.5)
    await expect(page.locator(".panel")).not.toHaveClass(/scrolled/)

    await page.locator(".panel-body").evaluate(body => body.scrollTop = 240)
    await expect(page.locator(".panel")).toHaveClass(/scrolled/)
    await expect.poll(() => page.locator(".panel").evaluate(panel => getComputedStyle(panel, "::before").opacity)).toBe("1")
    expect(await head()).toEqual({ under, content: content - 240, touched: "grabber" })
    expect((await first.boundingBox())!.y).toBeLessThan(under)
    await first.focus()
    expect((await first.boundingBox())!.y).toBeGreaterThanOrEqual(under - 0.5)
  }
})

test("a flick moves the sheet one detent on, and let go after a rest it settles at the nearest", async ({ page, fixture }) => {
  test.slow()
  await open(page, fixture.origin, "/map/")
  const half = await sheetHeight(page)
  const grabber = (await page.locator(".grabber").boundingBox())!
  const x = grabber.x + grabber.width / 2
  const y = grabber.y + grabber.height / 2

  // A short flick down lowers it, and a short flick up brings it to half, never straight to tall
  await flick(page, x, y, 40)
  const lowered = await sheetHeight(page)
  expect(lowered).toBeLessThan(half - 150)
  const low = (await page.locator(".grabber").boundingBox())!
  await flick(page, x, low.y + low.height / 2, -40)
  await holds(page, half)

  // Held a moment before letting go, however far it moved, it rests at the nearest: still half from a little way up
  await drag(page, x, y, -60)
  await holds(page, half)
  // And tall from most of the way there
  const tallest = await page.evaluate(() => document.querySelector("#app")!.clientHeight - 4 * parseFloat(getComputedStyle(document.documentElement).fontSize))
  await drag(page, x, y, -(tallest - half) * 0.8)
  const tall = await sheetHeight(page)
  expect(tall).toBeGreaterThan(half + 100)
  // A flick down from tall is half, not lowered
  const high = (await page.locator(".grabber").boundingBox())!
  await flick(page, x, high.y + high.height / 2, 40)
  await holds(page, half)
})

/** How far across the page shown is this instant, in px, mid-swipe included */
const acrossNow = (page: Page) =>
  page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.querySelector(".view")!).translate.split(" ")[0]) || 0))

/** A finger across the screen, to the right by some px, as finger is up or down it */
const sideways = async (page: Page, x: number, y: number, by: number, { steps = 10, rest = 150, onStep }: { steps?: number, rest?: number, onStep?: (step: number) => Promise<unknown> } = {}) => {
  const cdp = test.info().project.name === "chromium" ? await page.context().newCDPSession(page) : undefined
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number) =>
    cdp!.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: at, y }] })
  if (cdp)
    await touch("touchStart", x)
  else {
    await page.mouse.move(x, y)
    await page.mouse.down()
  }
  for (let step = 1; step <= steps; step++) {
    const at = x + by * step / steps
    await (cdp ? touch("touchMove", at) : page.mouse.move(at, y))
    await onStep?.(step)
  }
  if (rest)
    await page.waitForTimeout(rest)
  await (cdp ? touch("touchEnd", x + by) : page.mouse.up())
  if (cdp)
    await cdp.detach()
}

test("a swipe to the right takes a page back, following the finger, to the page it was opened over or home from the first; a short one springs back; the left edge, fields and a row that scrolls sideways are left alone; and a vertical drag still moves the sheet", async ({ page, fixture }) => {
  test.slow()
  await withEvent(page, Date.now())
  await open(page, fixture.origin, "/map/")
  const half = await sheetHeight(page)
  /** Left of the middle, on the page's heading, which is text and nothing else's to scroll */
  const x = 60
  const y = async (heading: string) => {
    const box = (await page.getByRole("heading", { name: heading }).boundingBox())!
    return box.y + box.height / 2
  }
  await page.getByRole("list", { name: "Now" }).locator(".row", { hasText: "Honors Drop In Advising" }).tap()
  await expect(page.getByRole("heading", { name: "Honors Drop In Advising" })).toBeVisible()
  await page.locator(".lines").getByRole("button", { name: /Huddleston Hall/ }).tap()
  await expect(page.getByRole("heading", { name: "Huddleston Hall" })).toBeVisible()

  // The page follows the finger, and let go far enough across, goes Back to the event it was opened from
  const seen: number[] = []
  await sideways(page, x, await y("Huddleston Hall"), 240, { onStep: async () => seen.push(await acrossNow(page)) })
  expect(seen.filter(across => across > 0).length).toBeGreaterThan(3)
  for (let i = 1; i < seen.length; i++)
    expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
  await expect(page.getByRole("heading", { name: "Honors Drop In Advising" })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/map/event/${HONORS}$`))
  expect(await acrossNow(page)).toBe(0)
  await holds(page, half)

  // A short one springs back, the page still shown where it rests
  const event = "Honors Drop In Advising"
  await sideways(page, x, await y(event), 40)
  await expect(page.getByRole("heading", { name: event })).toBeVisible()
  await expect.poll(() => acrossNow(page)).toBe(0)
  // From the screen's left edge, Safari's own swipe back, nothing happens
  await sideways(page, 8, await y(event), 240)
  await expect(page.getByRole("heading", { name: event })).toBeVisible()
  // A vertical drag on the page is the sheet's still, which stays tall through what follows
  await finger(page, 195, await y(event), -300)
  const tall = await sheetHeight(page)
  expect(tall).toBeGreaterThan(half + 100)
  await expect(page.getByRole("heading", { name: event })).toBeVisible()

  // Again, it's the home the event was opened from
  await sideways(page, x, await y(event), 240)
  await expect(page.locator(".agenda")).toBeVisible()
  await expect(page).toHaveURL(/\/map\/$/)
  await holds(page, tall)
  // On the home there's nothing to go back to: a swipe on its text does nothing
  await sideways(page, x, await y("Now"), 240)
  await expect(page.locator(".agenda")).toBeVisible()
  await expect(page).toHaveURL(/\/map\/$/)
  await holds(page, tall)

  // The first page this visit opened goes home, as its Back does
  await page.goto(fixture.origin + "/map/place/Kingsbury+Hall")
  await expect(page.getByRole("heading", { name: "Kingsbury Hall" })).toBeVisible()
  await sideways(page, x, await y("Kingsbury Hall"), 240)
  await expect(page.locator(".agenda")).toBeVisible()
  await expect(page).toHaveURL(/\/map\/$/)

  // On a phone narrow enough that the day chips scroll sideways, a swipe on them scrolls them, and one on a field is
  // the field's; one on the form elsewhere goes home
  await page.setViewportSize({ width: 250, height: 844 })
  await page.goto(fixture.origin + "/map/new")
  await expect(page.getByRole("heading", { name: "New event" })).toBeVisible()
  const days = page.locator(".view .days").first()
  await days.evaluate(element => element.scrollLeft = 60)
  const chips = (await days.boundingBox())!
  await sideways(page, 40, chips.y + chips.height / 2, 120)
  await expect(page.getByRole("heading", { name: "New event" })).toBeVisible()
  const what = (await page.getByLabel("What").boundingBox())!
  await sideways(page, 40, what.y + what.height / 2, 120)
  await expect(page.getByRole("heading", { name: "New event" })).toBeVisible()
  const legend = (await page.locator(".when-fields legend").first().boundingBox())!
  await sideways(page, 40, legend.y + legend.height / 2, 120)
  await expect(page.locator(".agenda")).toBeVisible()
  await expect(page).toHaveURL(/\/map\/$/)
})
