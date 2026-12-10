// The social layer on a phone, against the Worker's app served from Node (tests/worker/serve.mts): today's list
// plans a trip by an event's start; an event made here opens for anyone and counts them going, of its spots;
// sharing makes a story image; an event of times to pick takes marks, its host sets one, and those who marked it
// are asked "Going?"; its host edits it; a code links two devices, whose permit, set or removed, reaches the other; a
// first visit asks once for a device its cookie keeps, without an error; and an emailed code verifies an address.
// Screenshots go to NOTUNH_SHOTS when it's set

import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test as base, expect, devices, type Browser, type Page } from "@playwright/test"
import { type Fixture, type Worker, SHOTS, open, shoot, startFixture, startWorker } from "./fixture.mts"
import { pinPath } from "../../src/social/event.mts"
import { addDays, atClock, hhmm, localDay } from "../../src/shared/time.mts"
import { jsx } from "bruh/server"
import { PAGES } from "../../src/shell/pages.mts"


/** The Worker's app, started once for every test this process runs of this file, for each browser in turn */
let worker: Worker | undefined

const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    worker ??= await startWorker(process.env.NOTUNH_DIST!)
    const fixture = await startFixture(process.env.NOTUNH_DIST!, { worker: worker!.origin })
    await use(fixture)
    await fixture.close()
  }
})

test.afterAll(() => {
  worker?.process.kill()
  worker = undefined
})

// A phone, with every other origin out of reach
const { defaultBrowserType, ...phone } = devices["iPhone 13"]
test.use({ ...phone, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" }, timezoneId: "America/New_York" })

const openMap = (page: Page, origin: string) =>
  open(page, origin, "/map/")

/** How long a linking code lasts */
const LINK_MS = 2 * 60_000

/** A linking code as shown, once the Worker has given one */
const CODE = /^[2-9A-Z]{4}-[2-9A-Z]{4}$/

type Timed = { id: string, start: number, end: number, place?: string, source: string, game?: { result?: unknown } }

/**
 * The build's placed events, or others given, moved to today, each starting an hour after the last from a whole hour
 * ahead, so the list has them, a game among them as yet unplayed; gives them as moved, once the page has asked
 */
const eventsToday = async (page: Page, base: number, given?: Timed[]) => {
  const moved: Timed[] = []
  await page.route(/\/assets\/events-[\w-]+\.json$/, async route => {
    const data = await (await route.fetch()).json() as { fetched: number, events: Timed[] }
    data.events = (given ?? data.events).filter(event => event.place).map((event, i) => ({
      ...event,
      start: base + (i + 1) * 3_600_000,
      end:   base + (i + 2) * 3_600_000,
      ...event.game && { game: { ...event.game, result: undefined } }
    }))
    moved.splice(0, moved.length, ...data.events)
    await route.fulfill({ json: data })
  })
  return moved
}

/** Fills a day, a start and an end, the nth offered, with an hour from a moment */
const fillWhen = async (page: Page, n: number, at: number) => {
  await page.locator("input[name=day]").nth(n).fill(localDay(at))
  await page.locator("input[name=start]").nth(n).fill(hhmm(at))
  await page.locator("input[name=end]").nth(n).fill(hhmm(at + 3_600_000))
}

/**
 * Moves the page's clock on, 15 s at a time, firing what's due by each step rather than every frame between, as
 * `runFor` would, which with the map loaded takes longer than a test has, and minutes in WebKit (docs/testing.md)
 */
const moveOn = async (page: Page, ms: number) => {
  for (let left = ms; left > 0; left -= 15_000)
    await page.clock.fastForward(Math.min(left, 15_000))
}

/**
 * Makes an event through the form, an hour and a half from now, and another time two hours later if asked, and lands
 * on its page on the map; gives the link anyone may open it at
 */
const makePin = async (page: Page, title: string, { place = "Thompson Hall", more = false, spots = "" } = {}) => {
  await page.getByRole("button", { name: "New event" }).click()
  await page.getByLabel("What").fill(title)
  await page.locator("input[name=place]").fill(place)
  await page.getByLabel("Where exactly").fill("by the steps")
  const at = Date.now() + 90 * 60_000
  await fillWhen(page, 0, at)
  if (more) {
    await page.getByRole("button", { name: "+ Another time" }).click()
    await fillWhen(page, 1, at + 2 * 3_600_000)
  }
  await page.getByLabel("Spots").fill(spots)
  await shoot(page, more ? "new-event-times" : "new-event")
  await page.getByRole("button", { name: "Post it" }).click()
  await expect(page).toHaveURL(/\/map\/event\/[\w-]+$/)
  await expect(page.getByRole("heading", { name: title })).toBeVisible()
  return pinPath(decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!))
}

/** Another phone, with no history, as someone the link was sent to */
const stranger = (browser: Browser) =>
  browser.newContext({ ...phone, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } })

test("the new-event form finds a place by what people call it, taking the first found once Where is left, and keeps what's typed as the clock moves on", async ({ page, fixture }) => {
  await page.clock.install()
  await openMap(page, fixture.origin)
  // Below what the half-raised sheet shows, so it's scrolled to in the sheet's body, as a finger would, rather than
  // brought into view as Playwright would, by scrolling the page the map never scrolls
  const add = page.getByRole("button", { name: "New event" })
  await add.waitFor()
  await add.evaluate(row => {
    const body = document.querySelector(".panel-body")!
    body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - 40
  })
  await add.tap()
  const where = page.locator("input[name=place]")
  const exactly = page.getByLabel("Where exactly")
  await page.getByLabel("What").fill("Pickup frisbee")

  // Typed as people say it, the building is offered first, and a tap takes it and leaves the field
  await where.tap()
  await where.pressSequentially("mub")
  await expect(page.getByRole("option").first()).toHaveText("Memorial Union Building")
  await page.getByRole("option", { name: "Memorial Union Building" }).tap()
  await expect(where).toHaveValue("Memorial Union Building")
  await expect(where).not.toBeFocused()
  await expect(page.getByRole("option")).toHaveCount(0)

  // Filled on slowly, over a few of the clock's ticks, everything stays as typed and picked
  await exactly.fill("by the steps")
  await page.getByRole("button", { name: "Tomorrow" }).first().tap()
  await moveOn(page, 60_000)
  await expect(page.getByLabel("What")).toHaveValue("Pickup frisbee")
  await expect(where).toHaveValue("Memorial Union Building")
  await expect(exactly).toHaveValue("by the steps")
  await expect(page.getByRole("button", { name: "Tomorrow" }).first()).toHaveAttribute("aria-pressed", "true")

  // A nickname typed whole is its place once the field is left, by Enter, which posts nothing, or by a tap elsewhere,
  // and words naming nothing the map knows stay as typed, said to be nowhere it knows (PIN-02)
  const elsewhere = page.getByLabel("What")
  await where.fill("hoco")
  await where.press("Enter")
  await expect(where).toHaveValue("Holloway Commons")
  await expect(page).toHaveURL(/\/map\/new$/)
  await where.fill("t-hall")
  await elsewhere.tap()
  await expect(where).toHaveValue("Thompson Hall")
  await where.fill("nowhere at all")
  await elsewhere.tap()
  await expect(where).toHaveValue("nowhere at all")
  await expect(where).toHaveAttribute("aria-invalid", "true")

  // Posted, the event is at the place taken
  await where.fill("Philly")
  await elsewhere.tap()
  await page.getByRole("button", { name: "Post it" }).tap()
  await expect(page).toHaveURL(/\/map\/event\/[\w-]+$/)
  await expect(page.locator(".view")).toContainText("Philbrook Hall · by the steps")
})

test("today's list opens an event's page, whose Directions plans a trip to its place by its start", async ({ page, fixture }) => {
  // Mid-morning today, so the events after it are today's whatever the time this runs
  const base = atClock(localDay(Date.now()), "10:00")
  await page.clock.setFixedTime(base)
  const moved = await eventsToday(page, base)
  await openMap(page, fixture.origin)
  // An event's own row, not a fold's line nor New event, as the build's classes on Campus Rec's calendar are an
  // activity's sessions, folded (HOME-05), and may leave one such row
  const rows = page.getByRole("list", { name: "Today" }).locator(":scope > li > button.row:not(.add)")
  await expect(rows.first()).toBeVisible()
  await shoot(page, "today")
  await rows.first().click()
  await expect(page).toHaveURL(/\/map\/event\//)
  await expect(page.locator(".back")).toHaveText(/Map/)
  // The event opened, whichever the build's events put second, as a series' sessions are told once
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!)
  const event = moved.find(event => event.id === id)!
  await page.getByRole("button", { name: "Directions" }).click()
  await expect(page.getByRole("button", { name: "Arrive by" })).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator("input[type=time]")).toHaveValue(hhmm(event.start))
  await expect(page.getByPlaceholder("Where to?")).not.toHaveValue("")
  await shoot(page, "planned-from-event")
  // Back from the trip is the event's page again
  await page.goBack()
  await expect(page.getByRole("button", { name: "Directions" })).toBeVisible()
})

test("today's list has sport clubs' home events, by club, at the fields the map knows", async ({ page, fixture }) => {
  // The fixtures' rather than the build's, which has whatever the calendars said the night it was made
  const { events } = JSON.parse(readFileSync(new URL("../fixtures/data/src/map/events.json", import.meta.url), "utf8")) as { events: Timed[] }
  // The lacrosse game, the fourth placed, on in this hour, so it's on today's list whatever the time of day
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000
  await page.clock.setFixedTime(hour)
  await eventsToday(page, hour - 4 * 3_600_000, events.filter(event => event.source === "dserec"))
  await openMap(page, fixture.origin)
  // Under way, so in Now, with the rest of the day under it
  const rows = page.getByRole("list", { name: /^(Now|Today)$/ }).locator(".row")
  const row = rows.filter({ hasText: "Women’s Lacrosse game: UNHWCL Play Day" })
  await expect(row).toBeVisible()
  await expect(row).toContainText("Bremner Field")
  if (SHOTS) {
    await rows.last().scrollIntoViewIfNeeded()
    await shoot(page, "today-clubs")
  }
})

test("an event made here opens for anyone with the link, who can say they're going, of its spots, and its page previews it", async ({ page, browser, fixture }) => {
  // Three pages over three devices, the host's the map, which Chromium draws in software
  test.slow()
  await openMap(page, fixture.origin)
  const path = await makePin(page, "Pickup tennis", { spots: "2" })
  await expect(page.getByText("2 spots", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Going · 0 of 2" })).toBeVisible()
  await shoot(page, "event-host")

  // Someone else, on another phone with no history, from the link alone
  const other = await stranger(browser)
  const guest = await other.newPage()
  await open(guest, fixture.origin, path)
  await expect(guest.getByRole("heading", { name: "Pickup tennis" })).toBeVisible()
  await expect(guest.getByText("Thompson Hall")).toBeVisible()
  await expect(guest.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0)
  await guest.getByRole("button", { name: "Going · 0 of 2" }).click()
  await expect(guest.getByRole("button", { name: "Going · 1 of 2" })).toHaveAttribute("aria-pressed", "true")
  // Pressed as it's tapped, it's the Worker's once it's no longer busy
  await expect(guest.getByRole("button", { name: "Going · 1 of 2" })).not.toHaveAttribute("aria-busy", "true")
  await shoot(guest, "event-guest")
  // The page the Worker serves carries the event for link previews
  const html = await (await fetch(fixture.origin + path)).text()
  expect(html).toContain("<title>Pickup tennis · UNH event · notunh</title>")
  expect(html).toMatch(/<meta property="og:description" content="[^"]*Thompson Hall[^"]*1 going">/)
  // Directions is the event on the map, whose Directions plans the trip to it
  await guest.getByRole("link", { name: "Directions" }).click()
  await expect(guest).toHaveURL(/\/map\/event\//)
  await guest.getByRole("button", { name: "Directions" }).click()
  await expect(guest.getByPlaceholder("Where to?")).toHaveValue("Thompson Hall")
  await expect(guest.getByRole("button", { name: "Arrive by" })).toHaveAttribute("aria-pressed", "true")
  await other.close()

  // The host takes the last spot, after which it's full to anyone else
  await page.reload()
  await page.getByRole("button", { name: "Going · 1 of 2" }).click()
  // Shown at once, and busy until the Worker has taken it, which is when it's full to anyone else
  await expect(page.getByRole("button", { name: "Going · 2 of 2" })).not.toHaveAttribute("aria-busy", "true")
  const late = await stranger(browser)
  const third = await late.newPage()
  await open(third, fixture.origin, path)
  await expect(third.getByRole("button", { name: "Full" })).toBeDisabled()
  await late.close()

  // Deleting asks first: Keep keeps it, and so does Escape; Delete deletes it
  const asked = page.getByRole("dialog")
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(asked).toBeVisible()
  await asked.getByRole("button", { name: "Keep" }).click()
  await expect(asked).toBeHidden()
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(asked).toBeHidden()
  await expect(page.getByRole("button", { name: "Going · 2 of 2" })).toBeVisible()
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  await shoot(page, "event-delete-asked")
  await asked.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(page.getByText("This event is gone.")).toBeVisible()
  expect((await fetch(fixture.origin + path)).status).toBe(404)
})

test("a link to an event's page on the map previews it with a card of its own, while the map kept for offline stays the map's, which opens any page offline", async ({ page, browser, fixture }) => {
  test.slow()
  await openMap(page, fixture.origin)
  const id = decodeURIComponent((await makePin(page, "Bring your own board games", { place: "Dimond Library" })).slice("/p/".length))
  const link = `/map/event/${id}`
  const asset = readFileSync(join(process.env.NOTUNH_DIST!, "map/index.html"), "utf8")

  // As a crawler asks: the map with the event in its head, and its card, and the map itself as built
  const html = await (await fetch(fixture.origin + link)).text()
  expect(html).toContain("<title>Bring your own board games · UNH event · notunh</title>")
  expect(html).toMatch(/<meta name="description" content="\w{3}, \w{3} \d{1,2} [^"]+ · Dimond Library · by the steps">/)
  const image = html.match(/<meta property="og:image" content="([^"]+)">/)![1]
  expect(image).toMatch(new RegExp(`^https://notunh\\.app/map/card/event/${id}\\?v=[0-9a-f]{12}$`))
  const card = await fetch(fixture.origin + image.slice("https://notunh.app".length))
  expect(card.headers.get("content-type")).toBe("image/png")
  const png = new DataView(await card.arrayBuffer())
  expect([png.getUint32(16), png.getUint32(20)]).toEqual([1200, 630])
  if (SHOTS)
    writeFileSync(join(SHOTS, `preview-${test.info().project.name}.png`), new Uint8Array(png.buffer))
  expect(await (await fetch(`${fixture.origin}/map/`)).text()).toBe(asset)
  const gone = await fetch(`${fixture.origin}/map/event/nope`)
  expect(gone.status).toBe(404)
  expect(await gone.text()).toBe(asset.replace("</head>", `<meta name="robots" content="noindex"></head>`))

  // Someone opening the link: the map at the event, then again from the service worker's copy, which is the map's
  const other = await stranger(browser)
  const guest = await other.newPage()
  await open(guest, fixture.origin, link)
  await expect(guest.getByRole("heading", { name: "Bring your own board games" })).toBeVisible()
  await guest.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const kept = () => guest.evaluate(async () => (await (await caches.open("app-v2")).match("/map/"))?.text())
  await expect.poll(kept, { timeout: 10_000 }).toBeTruthy()
  await guest.goto(fixture.origin + link)
  await expect(guest.getByRole("heading", { name: "Bring your own board games" })).toBeVisible()
  await guest.goto(`${fixture.origin}/map/place/Dimond+Library`)
  await expect(guest.getByRole("heading", { name: "Dimond Library" })).toBeVisible()
  const copy = (await kept())!
  expect(copy).not.toContain("board games")
  expect(copy).not.toContain("/map/card/")
  expect(copy).toContain(`${jsx("title", { children: PAGES["/map/"].title })}`)
  // Offline, a page's path opens from that copy, as the map at that page
  await fixture.setOffline(true)
  await guest.goto(fixture.origin + link)
  await expect(guest).toHaveTitle(PAGES["/map/"].title)
  await expect(guest.locator(".panel")).toBeVisible()
  await guest.goto(`${fixture.origin}/map/place/Dimond+Library`)
  await expect(guest.getByRole("heading", { name: "Dimond Library" })).toBeVisible()
  await fixture.setOffline(false)
  await other.close()
})

test("sharing makes a story image, 1080 by 1920, handed to the share sheet with the link copied", async ({ page, fixture }) => {
  await page.addInitScript(() => {
    const shared: { name: string, type: string, size: number, width?: number, height?: number }[] = []
    Object.assign(window, { shared })
    navigator.canShare = () => true
    navigator.share = async ({ files }: ShareData) => {
      for (const file of files ?? []) {
        const bitmap = await createImageBitmap(file)
        shared.push({ name: file.name, type: file.type, size: file.size, width: bitmap.width, height: bitmap.height })
      }
    }
  })
  // The map, then a 1080 by 1920 canvas, which Chromium draws in software
  test.slow()
  await openMap(page, fixture.origin)
  await makePin(page, "Study at the library", { place: "Dimond Library" })
  await page.getByRole("button", { name: "Share" }).click()
  await expect(page.getByText("Link copied. In Instagram, add a Link sticker and paste.")).toBeVisible({ timeout: 30_000 })
  const shared = await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)
  expect(shared).toHaveLength(1)
  expect(shared[0]).toMatchObject({ type: "image/png", width: 1080, height: 1920 })
  expect((shared[0] as { size: number }).size).toBeGreaterThan(10_000)
  await shoot(page, "shared")
})

test("an event of two times takes marks with no Going, its host sets one, and whoever marked it is asked Going?, which a tap answers", async ({ page, browser, fixture }) => {
  // Three pages over three devices, the host's the map, which Chromium draws in software
  test.slow()
  await openMap(page, fixture.origin)
  const path = await makePin(page, "Board games", { more: true })
  await expect(page.getByText("Time to pick")).toBeVisible()
  await expect(page.getByRole("heading", { name: "Set the time" })).toBeVisible()
  await expect(page.locator(".time")).toHaveCount(2)
  await expect(page.getByRole("button", { name: /^Going/ })).toHaveCount(0)

  // Two people mark the later time, and one of them the earlier too
  const [one, two] = await Promise.all([stranger(browser), stranger(browser)])
  const [marker, other] = await Promise.all([one.newPage(), two.newPage()])
  for (const [who, times] of [[marker, [1]], [other, [0, 1]]] as const) {
    await open(who, fixture.origin, path)
    await expect(who.getByRole("heading", { name: "Mark the times that work" })).toBeVisible()
    await expect(who.getByRole("button", { name: /^Going/ })).toHaveCount(0)
    await expect(who.getByRole("button", { name: "Set" })).toHaveCount(0)
    for (const time of times) {
      await who.locator(".time").nth(time).getByRole("button", { name: "Mark" }).click()
      await expect(who.locator(".time").nth(time).getByRole("button", { name: "Works for me" })).toHaveAttribute("aria-pressed", "true")
    }
  }
  await expect(other.locator(".time").nth(1)).toContainText("2 can make it")
  // Unmarking takes one away, and marking again puts it back, once
  await other.locator(".time").nth(0).getByRole("button", { name: "Works for me" }).click()
  await expect(other.locator(".time").nth(0)).toContainText("0 can make it")
  await shoot(other, "marks")

  // The host sets the later time, which makes it an ordinary event that nobody is going to yet
  await page.reload()
  await expect(page.locator(".time").nth(1)).toContainText("2 can make it")
  await page.locator(".time").nth(1).getByRole("button", { name: "Set" }).click()
  await expect(page.getByText("Time to pick")).toHaveCount(0)
  await expect(page.locator(".time")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Going · 0" })).toBeVisible()
  await shoot(page, "set")

  // One who marked it is asked on the page; tapping the push's link answers Going for the other
  await marker.reload()
  await expect(marker.getByText(/^Set for \w{3} \d{1,2}:\d\d\s[AP]M · Going\?$/)).toBeVisible()
  await shoot(marker, "asked")
  await marker.getByRole("button", { name: "Going · 0" }).click()
  await expect(marker.getByRole("button", { name: "Going · 1" })).toHaveAttribute("aria-pressed", "true")
  await expect(marker.getByText(/Going\?$/)).toHaveCount(0)
  await other.goto("about:blank")
  await other.goto(`${fixture.origin}${path}#going`)
  await expect(other.getByRole("button", { name: "Going · 2" })).toHaveAttribute("aria-pressed", "true")
  expect(new URL(other.url()).hash).toBe("")
  await Promise.all([one.close(), two.close()])
})

test("an event's page shows what the Worker last answered this device, Going included, when it's returned to", async ({ page, fixture }) => {
  await openMap(page, fixture.origin)
  await makePin(page, "Chess in the lounge", { spots: "3" })
  await page.getByRole("button", { name: "Going · 0 of 3" }).click()
  await expect(page.getByRole("button", { name: "Going · 1 of 3" })).toHaveAttribute("aria-pressed", "true")
  // Away to the place's page and back, the page is as it was left, not as it was first read
  await page.getByRole("button", { name: "Thompson Hall" }).click()
  await expect(page.getByRole("heading", { name: "Thompson Hall" })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("button", { name: "Going · 1 of 3" })).toHaveAttribute("aria-pressed", "true")
  // Opened afresh, it's asked for again
  await page.reload()
  await expect(page.getByRole("button", { name: "Going · 1 of 3" })).toHaveAttribute("aria-pressed", "true")
})

test("a code shown on one device, typed on another, links them as one person", async ({ page, browser, fixture }) => {
  // Three map pages over two devices, which Chromium draws in software: nothing here waits on a clock, but the whole
  // takes more than one page's budget when every core is busy with the other tests
  test.slow()
  await openMap(page, fixture.origin)
  const path = await makePin(page, "Linked pin")
  const other = await stranger(browser)
  const laptop = await other.newPage()
  await openMap(laptop, fixture.origin)
  await laptop.getByRole("button", { name: "You", exact: true }).click()
  await laptop.getByRole("button", { name: "Show a code on this device" }).click()
  await expect(laptop.locator(".code")).toHaveText(CODE)
  const code = (await laptop.locator(".code").textContent())!
  await expect(laptop.getByRole("img", { name: `QR code for ${code}` })).toBeVisible()
  await shoot(laptop, "link-code")

  await expect(laptop.getByText("On your other device:")).toBeVisible()

  // The phone opens the code's link, as scanning the QR does, which asks at the top of You before linking
  await page.goto(`${fixture.origin}/map/#link=${code.replace("-", "").toLowerCase()}`)
  const asking = page.getByRole("region", { name: "Link a device" })
  await expect(asking).toContainText(`Link the device showing ${code}?`)
  await expect(asking.getByRole("button", { name: "Link that device" })).toBeInViewport()
  await shoot(page, "link-asked")
  await asking.getByRole("button", { name: "Link that device" }).click()
  await expect(asking.getByRole("status")).toHaveText("Linked. That device shares your courses, saves, and settings with this one now.")
  await shoot(page, "link-approved")
  // Back on the laptop, which asks at once rather than at its next poll, however loaded the machine
  await laptop.bringToFront()
  await laptop.evaluate(() => dispatchEvent(new FocusEvent("focus")))
  await expect(laptop.getByText("Linked. Your courses, saves, and settings from your other device are here now.")).toBeVisible()
  await expect(laptop.locator(".code")).toHaveCount(0)
  await shoot(laptop, "link-linked")
  // Opened again, the code is said to be linked already
  await page.goto(`${fixture.origin}/map/#link=${code.replace("-", "")}`)
  await page.getByRole("button", { name: "Link that device" }).click()
  await expect(page.getByRole("region", { name: "Link a device" }).getByRole("status")).toHaveText("Already linked; that device has your things")
  // The laptop is the pin's maker now
  await laptop.goto(fixture.origin + path)
  await expect(laptop.getByRole("button", { name: "Delete", exact: true })).toBeVisible()
  await other.close()
})

test("a device's own code opened on it says to approve it on the other, a code used or expired says so, and Not now links nothing", async ({ page, browser, fixture }) => {
  test.slow()
  await page.clock.install()
  await openMap(page, fixture.origin)
  await page.getByRole("button", { name: "You", exact: true }).click()
  await page.getByRole("button", { name: "Show a code on this device" }).click()
  await expect(page.locator(".code")).toHaveText(CODE)
  const own = (await page.locator(".code").textContent())!
  // Its own QR, scanned with its own camera
  await page.goto(`${fixture.origin}/map/#link=${own.replace("-", "")}`)
  await page.getByRole("button", { name: "Link that device" }).click()
  await expect(page.getByRole("region", { name: "Link a device" }).getByRole("status")).toHaveText("That's this device's own code; approve it on your other device")
  await shoot(page, "link-own-code")

  // Not now leaves the other device as it was
  const other = await stranger(browser)
  const laptop = await other.newPage()
  await openMap(laptop, fixture.origin)
  await laptop.getByRole("button", { name: "You", exact: true }).click()
  await laptop.getByRole("button", { name: "Show a code on this device" }).click()
  await expect(laptop.locator(".code")).toHaveText(CODE)
  const code = (await laptop.locator(".code").textContent())!
  await page.goto(`${fixture.origin}/map/#link=${code.replace("-", "")}`)
  await page.getByRole("button", { name: "Not now" }).click()
  await expect(page.getByRole("region", { name: "Link a device" })).toHaveCount(0)
  // Two minutes on by the Worker's clock, which a code's time is kept by, the laptop says its code expired, and so
  // does approving it
  await fetch(`${worker!.origin}/__clock?by=${LINK_MS + 3_000}`, { method: "POST" })
  await laptop.evaluate(() => dispatchEvent(new FocusEvent("focus")))
  await expect(laptop.getByText("The code expired before it was approved. Show a new one.")).toBeVisible()
  await fetch(`${worker!.origin}/__clock?by=${-(LINK_MS + 3_000)}`, { method: "POST" })
  await shoot(laptop, "link-expired")
  await other.close()
})

test("approving a code shown by a verified device shows its address on the approving one, without a reload", async ({ page, browser, fixture }) => {
  // Two devices' map pages, drawn in software beside the other tests
  test.slow()
  // The laptop verifies an address, then shows a code
  const other = await stranger(browser)
  const laptop = await other.newPage()
  await openMap(laptop, fixture.origin)
  await laptop.getByRole("button", { name: "You", exact: true }).click()
  await laptop.getByLabel("UNH email").fill("bo@unh.edu")
  await laptop.getByRole("button", { name: "Send code" }).click()
  await expect(laptop.getByText("Code sent to bo@unh.edu")).toBeVisible()
  const mail = await (await fetch(`${worker!.origin}/__mail`)).json() as { subject: string }
  await laptop.getByLabel("Code from the email").fill(mail.subject.slice(0, 6))
  await laptop.getByRole("button", { name: "Confirm" }).click()
  await expect(laptop.getByText("Verified as")).toBeVisible()
  await laptop.getByRole("button", { name: "Show a code on this device" }).click()
  await expect(laptop.locator(".code")).toHaveText(CODE)
  const code = (await laptop.locator(".code").textContent())!

  // The phone, verified as nobody, approves it, and is bo@unh.edu at once
  await openMap(page, fixture.origin)
  await page.getByRole("button", { name: "You", exact: true }).click()
  await page.getByLabel("Code from another device").fill(code)
  await page.getByRole("button", { name: "Approve" }).click()
  await expect(page.getByText("Linked. That device shares")).toBeVisible()
  await expect(page.getByText("Verified as")).toContainText("bo@unh.edu")
  await other.close()
})

test("a code emailed to a UNH address verifies this device once typed back, which lets it list a pin on the map", async ({ page, fixture }) => {
  await openMap(page, fixture.origin)
  await page.getByRole("button", { name: "You", exact: true }).click()
  await page.getByLabel("UNH email").fill("ana@wildcats.unh.edu")
  await page.getByRole("button", { name: "Send code" }).click()
  await expect(page.getByText("Code sent to ana@wildcats.unh.edu")).toBeVisible()
  const mail = await (await fetch(`${worker!.origin}/__mail`)).json() as { to: string, subject: string }
  expect(mail.to).toBe("ana@wildcats.unh.edu")
  await page.getByLabel("Code from the email").fill(mail.subject.slice(0, 6))
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Verified as")).toBeVisible()
  await page.getByRole("button", { name: "Back to Map" }).click()
  await page.getByRole("button", { name: "New event" }).click()
  const listed = page.getByRole("button", { name: "Everyone", exact: true })
  await expect(listed).toBeEnabled()
  await listed.click()
  await page.getByLabel("What").fill("Open mic")
  await page.locator("input[name=place]").fill("Memorial Union Building")
  // From this hour, so it's under way and on today's list whatever the time this runs
  await fillWhen(page, 0, Math.floor(Date.now() / 3_600_000) * 3_600_000)
  await page.clock.setFixedTime(Date.now())
  await page.getByRole("button", { name: "Post it" }).click()
  await expect(page.getByRole("heading", { name: "Open mic" })).toBeVisible()
  // Listed on today's map for everyone
  await page.goto(fixture.origin + "/map/")
  await expect(page.getByRole("list", { name: "Now" }).locator(".row", { hasText: "Open mic" })).toBeVisible()
  await shoot(page, "today-with-pin")
  // And one for tomorrow, under tomorrow's heading
  const tomorrow = atClock(addDays(localDay(Date.now()), 1), "18:00")
  await page.getByRole("button", { name: "New event" }).click()
  await page.getByRole("button", { name: "Everyone", exact: true }).click()
  await page.getByLabel("What").fill("AI club")
  await page.locator("input[name=place]").fill("Memorial Union Building")
  await fillWhen(page, 0, tomorrow)
  await page.getByRole("button", { name: "Post it" }).click()
  await expect(page.getByRole("heading", { name: "AI club" })).toBeVisible()
  // On the week's page, tomorrow
  await page.goto(fixture.origin + `/map/week?day=${localDay(tomorrow)}`)
  await expect(page.locator(`#week-${localDay(tomorrow)}`).locator(".row", { hasText: "AI club" })).toBeVisible()
  // Opened from the list, which never says whose it is, it's still its host's to edit and delete, and deleted, it's
  // off the list Back returns to
  await page.locator(`#week-${localDay(tomorrow)}`).locator(".row", { hasText: "AI club" }).click()
  await expect(page.getByRole("link", { name: "Edit" })).toBeVisible()
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(page.getByText("This event is gone.")).toBeVisible()
  await page.getByRole("button", { name: /^Back to/ }).click()
  await expect(page.locator(".row", { hasText: "AI club" })).toHaveCount(0)
})

type Mail = { to: string, subject: string, text: string }

/** Every code the Worker has emailed, oldest first, as their inbox has them */
const inbox = async () =>
  await (await fetch(`${worker!.origin}/__mail?all`)).json() as Mail[]

/** A code's six digits, and the path its link opens */
const codeOf = (mail: Mail) =>
  ({ code: mail.subject.slice(0, 6), link: mail.text.match(/https:\/\/notunh\.app(\/map\/#verify=\S+)/)![1] })

/** What You's email says it did, or why not */
const notice = (page: Page) =>
  page.locator(".you-section .notice")

/** You, opened from the map */
const openYou = async (page: Page, origin: string) => {
  await openMap(page, origin)
  await page.getByRole("button", { name: "You", exact: true }).click()
}

test("a code sent to a mistyped address is left behind by Change, the code goes with the address shown, and a code pasted with a space verifies it", async ({ page, fixture }) => {
  await openYou(page, fixture.origin)
  const email = page.getByLabel("UNH email")
  await email.fill("dana@unh.edu")
  await email.press("Enter")
  await expect(page.getByText("Code sent to dana@unh.edu")).toBeVisible()
  // The address is shown, not editable, with the code field ready
  await expect(email).toBeHidden()
  await expect(page.getByLabel("Code from the email")).toBeFocused()
  await shoot(page, "email-sent")
  const typo = codeOf((await inbox()).at(-1)!)
  await page.getByRole("button", { name: "Change" }).click()
  await expect(email).toBeFocused()
  await expect(page.getByText("Code sent to")).toBeHidden()
  await email.fill("dan@unh.edu")
  await page.getByRole("button", { name: "Send code" }).click()
  await expect(page.getByText("Code sent to dan@unh.edu")).toBeVisible()
  // The first address's code is said to be another's, and the words go once the code's typed again
  const code = page.getByLabel("Code from the email")
  await expect(code).toHaveValue("")
  await code.fill(typo.code)
  await code.press("Enter")
  await expect(notice(page)).toHaveText("That code is for another address")
  await shoot(page, "email-other-address")
  const right = codeOf((await inbox()).at(-1)!)
  await code.fill(`${right.code.slice(0, 3)} ${right.code.slice(3)}`)
  await expect(code).toHaveValue(right.code)
  await expect(notice(page)).toHaveCount(0)
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Verified as")).toContainText("dan@unh.edu")
  await shoot(page, "email-verified")
})

test("a code asked for again, whose first email came late, still verifies, and a wrong one says how many tries are left", async ({ page, fixture }) => {
  await page.clock.install()
  await openYou(page, fixture.origin)
  await page.getByLabel("UNH email").fill("eli@unh.edu")
  await page.getByRole("button", { name: "Send code" }).click()
  await expect(page.getByText("Code sent to eli@unh.edu at")).toBeVisible()
  const late = codeOf((await inbox()).at(-1)!)
  // Sending again waits half a minute, here and at the Worker
  const again = page.getByRole("button", { name: "Send again" })
  await expect(again).toBeDisabled()
  await fetch(`${worker!.origin}/__clock?by=31000`, { method: "POST" })
  await moveOn(page, 31_000)
  await expect(again).toBeEnabled()
  await again.click()
  await expect(page.getByText("Sent again to eli@unh.edu at")).toBeVisible()
  await shoot(page, "email-sent-again")
  const code = page.getByLabel("Code from the email")
  const wrong = String((Number(late.code) + 1) % 1_000_000).padStart(6, "0")
  const newer = codeOf((await inbox()).at(-1)!)
  await code.fill(wrong === newer.code ? String((Number(late.code) + 2) % 1_000_000).padStart(6, "0") : wrong)
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(notice(page)).toHaveText("Not the code; 4 tries left")
  await shoot(page, "email-wrong")
  // The first email's code, arriving after the second was sent
  await code.fill(late.code)
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Verified as")).toContainText("eli@unh.edu")
})

test("a code's link opened on the device that asked for it verifies at once, opened again says it's already verified, and opened on another device is refused and offers a code", async ({ page, browser, fixture }) => {
  test.slow()
  await openYou(page, fixture.origin)
  await page.getByLabel("UNH email").fill("fay@unh.edu")
  await page.getByRole("button", { name: "Send code" }).click()
  await expect(page.getByText("Code sent to fay@unh.edu")).toBeVisible()
  // The email's link, opened on the phone that asked for it, as from its Mail app
  const first = codeOf((await inbox()).at(-1)!)
  await page.goto(fixture.origin + first.link)
  await expect(page.getByText("Verified as")).toContainText("fay@unh.edu")
  await shoot(page, "email-link-same-device")
  await page.goto(fixture.origin + first.link)
  await expect(notice(page)).toHaveText("Already verified.")
  await shoot(page, "email-link-again")

  // A link another device asked for, forwarded to a laptop, is refused there, which verifies and joins nothing, and is
  // offered a code of its own for the address
  await fetch(`${worker!.origin}/__clock?by=31000`, { method: "POST" })
  const other = await stranger(browser)
  const laptop = await other.newPage()
  await openYou(laptop, fixture.origin)
  const asking = await browser.newContext({ ...devices["iPhone 13"], proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } })
  const asker = await asking.newPage()
  await openYou(asker, fixture.origin)
  await asker.getByLabel("UNH email").fill("fay@unh.edu")
  await asker.getByRole("button", { name: "Send code" }).click()
  await expect(asker.getByText("Code sent to fay@unh.edu")).toBeVisible()
  const second = codeOf((await inbox()).at(-1)!)
  await open(laptop, fixture.origin, second.link)
  await expect(notice(laptop)).toHaveText("This link was sent from another device; send a code from this one")
  await expect(laptop.getByLabel("UNH email")).toHaveValue("fay@unh.edu")
  await expect(laptop.getByRole("button", { name: "Send code" })).toBeInViewport()
  await expect(laptop.getByRole("button", { name: "Verify this device" })).toHaveCount(0)
  await expect(laptop.getByText("Verified as")).toHaveCount(0)
  await shoot(laptop, "email-link-other-device")
  await laptop.getByRole("button", { name: "Send code" }).click()
  await expect(laptop.getByText("Code sent to fay@unh.edu")).toBeVisible()
  // Left unused, the link still verifies the device that asked for it
  await asker.goto(fixture.origin + second.link)
  await expect(asker.getByText("Verified as")).toContainText("fay@unh.edu")
  await other.close()
  await asking.close()
})

test("an event's host edits it, its title and time, and sees it changed on its page and in the week's list, and a guest sees no Edit", async ({ page, browser, fixture }) => {
  // Two devices' pages, drawn in software beside the other tests
  test.slow()
  await page.clock.install()
  // Verified, so the event is listed on the home for everyone
  await openMap(page, fixture.origin)
  await page.getByRole("button", { name: "You", exact: true }).click()
  await page.getByLabel("UNH email").fill("cy@unh.edu")
  await page.getByRole("button", { name: "Send code" }).click()
  await expect(page.getByText("Code sent to cy@unh.edu")).toBeVisible()
  const mail = await (await fetch(`${worker!.origin}/__mail`)).json() as { subject: string }
  await page.getByLabel("Code from the email").fill(mail.subject.slice(0, 6))
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Verified as")).toBeVisible()
  await page.getByRole("button", { name: "Back to Map" }).click()
  await page.getByRole("button", { name: "New event" }).click()
  await page.getByRole("button", { name: "Everyone", exact: true }).click()
  await page.getByLabel("What").fill("Frisbee")
  await page.locator("input[name=place]").fill("Thompson Hall")
  const tomorrow = atClock(addDays(localDay(Date.now()), 1), "16:00")
  await fillWhen(page, 0, tomorrow)
  await page.getByRole("button", { name: "Post it" }).click()
  await expect(page.getByRole("heading", { name: "Frisbee" })).toBeVisible()
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!)

  // Edit opens the form as the event is, which saves as edited, back on its page
  await page.getByRole("link", { name: "Edit" }).click()
  await expect(page).toHaveURL(new RegExp(`/map/edit/${id}$`))
  await expect(page.getByRole("heading", { name: "Edit event" })).toBeVisible()
  await expect(page.getByLabel("What")).toHaveValue("Frisbee")
  await expect(page.locator("input[name=place]")).toHaveValue("Thompson Hall")
  await expect(page.locator("input[name=day]").first()).toHaveValue(localDay(tomorrow))
  await expect(page.locator("input[name=start]").first()).toHaveValue("16:00")
  await expect(page.getByRole("button", { name: "Everyone", exact: true })).toHaveAttribute("aria-pressed", "true")
  await page.getByLabel("What").fill("Ultimate frisbee")
  const later = atClock(localDay(tomorrow), "18:30")
  await fillWhen(page, 0, later)
  // Filled on over a few of the clock's ticks, it stays as typed
  await moveOn(page, 60_000)
  await expect(page.getByLabel("What")).toHaveValue("Ultimate frisbee")
  await expect(page.locator("input[name=start]").first()).toHaveValue("18:30")
  if (SHOTS) {
    await page.getByRole("heading", { name: "Edit event" }).scrollIntoViewIfNeeded()
    await shoot(page, "event-edit")
  }
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page).toHaveURL(new RegExp(`/map/event/${id}$`))
  await expect(page.getByRole("heading", { name: "Ultimate frisbee" })).toBeVisible()
  await expect(page.locator(".view-when")).toContainText(/6:30/)
  // Back from the page is the map, never the form again
  await page.getByRole("button", { name: "Back to Map" }).click()
  await expect(page).toHaveURL(/\/map\/$/)
  await expect(page.getByRole("heading", { name: "Edit event" })).toHaveCount(0)

  // On the week's list, tomorrow, as edited
  await page.goto(fixture.origin + `/map/week?day=${localDay(tomorrow)}`)
  const row = page.locator(`#week-${localDay(tomorrow)}`).locator(".row", { hasText: "Ultimate frisbee" })
  await expect(row).toBeVisible()
  await expect(row).toContainText(/6:30/)

  // Someone else sees the edit, and no Edit of their own, on the map or at the link
  const other = await stranger(browser)
  const guest = await other.newPage()
  await open(guest, fixture.origin, `/map/event/${id}`)
  await expect(guest.getByRole("heading", { name: "Ultimate frisbee" })).toBeVisible()
  await expect(guest.getByRole("link", { name: "Edit" })).toHaveCount(0)
  await open(guest, fixture.origin, pinPath(id))
  await expect(guest.getByRole("heading", { name: "Ultimate frisbee" })).toBeVisible()
  await expect(guest.getByRole("link", { name: "Edit" })).toHaveCount(0)
  await other.close()
})

test("a permit set or removed on one of two linked devices reaches the other, and comes back to one whose storage was cleared, by its cookie", async ({ page, browser, fixture }) => {
  // A dozen map pages over two devices, each drawn in software beside the other tests: past test.slow()'s 90 s on a
  // busy machine, though nothing waits on a clock
  test.setTimeout(180_000)
  const parking = `${fixture.origin}/map/parking/Kingsbury+Hall`
  const permitOf = (on: Page) => on.locator(".view .parking-ask summary")
  /** The device's id, as its storage keeps it */
  const deviceOf = (on: Page) => on.evaluate(async () => (await (await (await caches.open("reminders-v1")).match("/state.json"))?.json())?.document?.device?.id as string | undefined)
  /** The page opened again until it says what's asked, as the other device's write reaches the Worker within a moment */
  const reaches = (on: Page, text: string) =>
    expect(async () => {
      await on.goto(parking)
      await expect(permitOf(on)).toContainText(text, { timeout: 2000 })
    }).toPass({ timeout: 20_000 })

  // Two devices, linked as one person
  await openMap(page, fixture.origin)
  const other = await stranger(browser)
  const laptop = await other.newPage()
  await openMap(laptop, fixture.origin)
  await laptop.getByRole("button", { name: "You", exact: true }).click()
  await laptop.getByRole("button", { name: "Show a code on this device" }).click()
  await expect(laptop.locator(".code")).toHaveText(CODE)
  const code = (await laptop.locator(".code").textContent())!
  // A link of its own, as the phone's camera opens it, rather than a fragment on the page it's on
  await page.goto(`${fixture.origin}/map/you#link=${code.replace("-", "")}`)
  await page.getByRole("button", { name: "Link that device" }).click()
  await expect(page.getByText("Linked. That device shares")).toBeVisible()

  // The phone sets a permit, and the laptop has it
  await page.goto(parking)
  await permitOf(page).click()
  await page.locator(".view").getByLabel("Permit", { exact: true }).selectOption("faculty")
  await expect(permitOf(page)).toContainText("faculty/staff")
  await reaches(laptop, "faculty/staff")

  // The laptop's storage is cleared, its id and secret with it, but not the Worker's cookie, with no page of the app
  // open to write anything back meanwhile: it's itself again, with the permit
  const id = await deviceOf(laptop)
  expect(id).toBeDefined()
  await laptop.close()
  const cleared = await other.newPage()
  await cleared.goto(`${fixture.origin}/icon.svg`)
  await cleared.evaluate(async () => {
    localStorage.clear()
    await caches.delete("reminders-v1")
  })
  expect(await cleared.evaluate(() => caches.has("reminders-v1"))).toBe(false)
  await reaches(cleared, "faculty/staff")
  await expect.poll(() => deviceOf(cleared), { timeout: 10_000 }).toBe(id)

  // And what it sets now reaches the phone
  await permitOf(cleared).click()
  await cleared.locator(".view").getByLabel("Permit", { exact: true }).selectOption("commuter")
  await reaches(page, "commuter")

  // The phone removes the permit, which syncs as cleared, and both devices go on syncing after it
  await permitOf(page).click()
  await page.locator(".view").getByLabel("Permit", { exact: true }).selectOption("")
  await expect(permitOf(page)).toContainText("no permit")
  await reaches(cleared, "no permit")
  await permitOf(cleared).click()
  await cleared.locator(".view").getByLabel("Permit", { exact: true }).selectOption("faculty")
  await reaches(page, "faculty/staff")
  await other.close()
})

test("a first visit asks the Worker once for a device its cookie keeps, is told there's none, and logs no error", async ({ page, fixture }) => {
  const asked: string[] = []
  const refused: string[] = []
  const errors: string[] = []
  const isApi = (url: string) => URL.canParse(url) && new URL(url).pathname.startsWith("/api/")
  page.on("request", request => void (isApi(request.url()) && asked.push(new URL(request.url()).pathname)))
  page.on("response", response => void (isApi(response.url()) && response.status() >= 400 && refused.push(`${response.status()} ${response.url()}`)))
  // The API's own, as the map's tiles and every other origin are out of reach here
  page.on("console", message => void (message.type() === "error" && isApi(message.location().url) && errors.push(message.text())))
  const answered = page.waitForResponse(response => response.url().endsWith("/api/session"))
  await openMap(page, fixture.origin)
  expect((await answered).status()).toBe(204)
  await expect(page.getByRole("button", { name: "You", exact: true })).toBeVisible()
  // Coming back to the page syncs again, and asks nothing more of the cookie
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await page.waitForLoadState("networkidle")
  expect(asked.filter(path => path === "/api/session")).toEqual(["/api/session"])
  expect(refused).toEqual([])
  expect(errors).toEqual([])
})
