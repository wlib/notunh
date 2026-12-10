// The harness itself, in both engines: the map is reached and a place's page at half is framed; the sheet's detents
// are read and set; the page objects find the search, a place's page, and Directions; a route that never fires is
// known; a persistent context keeps what a page put in Cache Storage across a load, which a throwaway WebKit context
// loses, and says so; a page's clock is skewed across a reload, and it's hidden and shown; positions are stamped in
// milliseconds; the site's server outlives a proxied POST cancelled midway, answers a path with an error or a portal's
// page and takes each back, and publishes the map's page anew; the Worker's guard refuses what it asks of the laundry
// vendor; and the build's data gives a grid, and its data as of now is what the app reads

import { connect } from "node:net"
import * as v from "valibot"
import type { Page } from "@playwright/test"
import { type Fixture, open, synced } from "../fixture.mts"
import { EventsData } from "../../../src/social/event.mts"
import { CoursesIndex } from "../../../src/courses/course.mts"
import { MenusIndex } from "../../../src/dining/menus.mts"
import { ROOMS } from "../../../src/laundry/rooms.mts"
import { assess } from "../../../src/laundry/infer.mts"
import { DAY, HOUR, localDay } from "../../../src/shared/time.mts"
import { expectFramed, mapReady, measure, visibleMapArea } from "./camera.mts"
import { directions, search, sheet, thing } from "./app.mts"
import { desktop, droppedLoads, expect, hide, moveClock, phone, prepare, routed, show, skewClock, test, unfired } from "./contexts.mts"
import { build, grid, hasTiles, lacking, patternOf, shiftedEvents, shiftedMenus, shiftedRoom, shiftedTerm, things } from "./data.mts"

const place = things.place.ordinary!

/** A page of the site's origin with nothing of the app on it, so what's kept there is only what the test keeps */
const openBlank = async (page: Page, fixture: Fixture) => {
  fixture.setPortal("/blank", "<title>Blank</title>")
  await page.goto(`${fixture.origin}/blank`)
}

test.describe("on a phone", () => {
  test.use(phone)

  test("the map is reached, a place's page opens at half with the place framed above the sheet, and a point off the map isn't, which the failure says", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await open(page, fixture.origin, place.path)
    await mapReady(page)
    await expect(sheet(page).heading).toHaveText(place.name)
    expect(await sheet(page).detent()).toBe("half")
    const { area } = await expectFramed(page, "focus", { center: 120 })
    expect(area.side).toBe("bottom")
    expect(await visibleMapArea(page)).toEqual(area)
    await expectFramed(page, place.at!)

    // Somewhere a degree north is far off the screen, and the failure says where, against what
    const [lon, lat] = place.at!
    expect((await measure(page, [lon, lat + 1])).outBy).toBeGreaterThan(1000)
    await expect(expectFramed(page, [lon, lat + 1], { timeout: 500 })).rejects.toThrow(/px outside the map in sight \[.*\] \(panel on the bottom\)/)
    expect((await measure(page, "trip")).box).toBeUndefined()
  })

  test("the sheet's detent is read, and set by a drag, a tap, and the keyboard", async ({ page, fixture }) => {
    await open(page, fixture.origin)
    const { detent, setDetent, height } = sheet(page)
    expect(await detent()).toBe("half")
    const half = await height()
    await setDetent("tall")
    expect(await height()).toBeGreaterThan(half)
    await setDetent("lowered")
    expect(await height()).toBeLessThan(half)
    await setDetent("half", "tap")
    expect(await height()).toBe(half)
    await setDetent("lowered", "key")
    await setDetent("half", "key")
    await setDetent("lowered", "tap")
    await setDetent("half")
    expect(await height()).toBe(half)
  })

  test("search finds a place, whose page offers Directions, which plan a trip there", async ({ page, fixture }) => {
    await open(page, fixture.origin)
    const { type, option, pick, field } = search(page)
    await type(place.name)
    await expect(option(place.name).first()).toBeVisible()
    await pick(place.name)
    await expect(thing(page).heading).toHaveText(place.name)
    await expect(page).toHaveURL(fixture.origin + place.path)
    await thing(page).directions.click()
    await expect(directions(page).to).toHaveValue(place.name)
    await sheet(page).back.click()
    await sheet(page).back.click()
    await expect(field).toBeVisible()
  })

  test("a route that never fires is known, and one that does isn't", async ({ page, fixture }) => {
    const never = await routed(page, "**/never-asked-for", route => route.abort())
    const events = await routed(page, patternOf("events"), route => route.fulfill({ json: shiftedEvents(Date.now(), []) }))
    expect(unfired()).toEqual(["**/never-asked-for", String(patternOf("events"))])
    await open(page, fixture.origin)
    await expect.poll(events.fired).toBeGreaterThan(0)
    expect(unfired()).toEqual(["**/never-asked-for"])
    // Left on, it would fail this test as it ends
    await never.off()
    expect(unfired()).toEqual([])
  })

  test("a persistent context keeps what's put in Cache Storage across a load", async ({ persistentContext, fixture }) => {
    const page = persistentContext.pages()[0]
    await openBlank(page, fixture)
    await page.evaluate(async () => (await caches.open("reminders-v1")).put("/prefs.json", Response.json({ document: { entries: { kept: { value: "yes" } } } })))
    await page.reload()
    expect(await synced(page, "kept")).toBe("yes")
    await page.goto(`${fixture.origin}/blank?again`)
    expect(await synced(page, "kept")).toBe("yes")
    expect(await page.evaluate(() => typeof globalThis.__map)).toBe("undefined")
  })

  test("a throwaway WebKit context loses what's put in Cache Storage as the next page loads, and is known to have", async ({ browser, browserName, deviceOptions, fixture }) => {
    // By hand, as the fixtures' own contexts would fail this test for what it's about
    const context = await prepare(await browser.newContext({ ...deviceOptions, serviceWorkers: "block" }), { watched: true })
    const page = await context.newPage()
    await openBlank(page, fixture)
    await page.evaluate(async () => (await caches.open("reminders-v1")).put("/prefs.json", Response.json({ document: { entries: { kept: { value: "yes" } } } })))
    expect(await synced(page, "kept")).toBe("yes")
    await page.reload()
    const lost = browserName === "webkit"
    expect(await synced(page, "kept")).toBe(lost ? null : "yes")
    await expect.poll(() => droppedLoads(context)).toEqual(lost ? [`${fixture.origin}/blank`] : [])
    await context.close()
  })

  test("a skewed clock outlives a reload and is moved on, and a page is hidden and shown", async ({ page, context, fixture }) => {
    await skewClock(context, 3 * DAY)
    await openBlank(page, fixture)
    const ahead = () => page.evaluate(() => [Date.now(), new Date().getTime(), new Date(0).getTime()])
    const near = (ms: number) => Math.abs(ms - Date.now())
    expect(near((await ahead())[0] - 3 * DAY)).toBeLessThan(HOUR)
    await page.reload()
    const [now, made, epoch] = await ahead()
    expect(near(now - 3 * DAY)).toBeLessThan(HOUR)
    expect(near(made - 3 * DAY)).toBeLessThan(HOUR)
    expect(epoch).toBe(0)
    await moveClock(page, -DAY)
    await page.reload()
    expect(near((await ahead())[0] + DAY)).toBeLessThan(HOUR)

    await page.evaluate(() => document.addEventListener("visibilitychange", () => document.title += document.visibilityState[0]))
    await hide(page)
    expect(await page.evaluate(() => [document.hidden, document.visibilityState])).toEqual([true, "hidden"])
    await show(page)
    expect(await page.evaluate(() => [document.hidden, document.title.slice(-2)])).toEqual([false, "hv"])
  })

  test("a position is stamped in milliseconds, at Thompson Hall", async ({ page, fixture }) => {
    await openBlank(page, fixture)
    const { timestamp, latitude } = await page.evaluate(() => new Promise<{ timestamp: number, latitude: number }>((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(({ timestamp, coords }) => resolve({ timestamp, latitude: coords.latitude }), reject)))
    expect(Math.abs(timestamp - Date.now())).toBeLessThan(DAY)
    expect(latitude).toBeCloseTo(43.1361, 4)
  })
})

test.describe("on a desktop", () => {
  test.use(desktop)

  test("the panel is at the map's side, with no detents, and a place's page is framed beside it", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await open(page, fixture.origin, place.path)
    await mapReady(page)
    expect(await sheet(page).detent()).toBeUndefined()
    const { area } = await expectFramed(page, "focus")
    expect(area.side).toBe("left")
  })
})

test.describe("the site's server", () => {
  test.use({ hasWorker: true })

  test("outlives a proxied POST cancelled midway, and says which", async ({ fixture }) => {
    const { port } = new URL(fixture.origin)
    const socket = connect(+port, "127.0.0.1")
    await new Promise<void>(resolve => socket.once("connect", resolve))
    // More promised than sent, then gone, as a browser that reloads mid-POST is
    socket.write("POST /api/state HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{")
    await expect.poll(() => fixture.requests).toContain("/api/state")
    socket.destroy()
    await expect.poll(() => fixture.cancelled).toEqual(["/api/state"])
    expect((await fetch(`${fixture.origin}/map/`)).status).toBe(200)
    expect((await fetch(`${fixture.origin}/api/laundry/rooms`)).status).toBe(200)
  })

  test("its Worker asks nothing of the laundry vendor: a room's machines are refused by the guard, and the Worker answers as when the vendor's down", async ({ fixture, worker }) => {
    const before = worker!.refused.length
    const answer = await fetch(`${fixture.origin}/api/laundry/rooms/${ROOMS[0].id}`)
    // The collector's last record where it has one, which this Worker never has, else that the vendor can't be reached
    expect(answer.status === 502 || answer.status === 200 && (await answer.json() as { isStale: boolean }).isStale).toBe(true)
    await expect.poll(() => worker!.refused.length).toBeGreaterThan(before)
    expect(worker!.refused.filter(host => ["127.0.0.1", "localhost"].includes(host))).toEqual([])
  })

  test("answers a path with an error or a portal's page, takes each back, and publishes the map's page anew", async ({ fixture }) => {
    const get = (path: string) => fetch(fixture.origin + path)
    const events = build.data.events
    await fixture.setStatus(events, 503)
    expect((await get(events)).status).toBe(503)
    await fixture.clearStatus(events)
    expect((await get(events)).status).toBe(200)

    fixture.setPortal(events, "<title>Sign in to the network</title>")
    const portal = await get(events)
    expect([portal.status, portal.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"])
    expect(await portal.text()).toContain("Sign in")
    fixture.setPortal(events)
    expect((await get(events)).headers.get("content-type")).toBe("application/json")

    const releaseOf = (html: string) => html.match(/<meta name="release" content="([^"]*)">/)![1]
    const first = await (await get("/map/")).text()
    const release = fixture.publishMap({ events: data => ({ ...data, events: [] }), code: true, worker: true })!
    const second = await (await get("/map/")).text()
    expect(releaseOf(second)).toBe(release)
    expect(release > releaseOf(first)).toBe(true)
    const renamed = second.match(/href="(\/assets\/events-[\w-]+\.json)"/)![1]
    expect(renamed).not.toBe(events)
    expect((await (await get(renamed)).json() as { events: unknown[] }).events).toEqual([])
    expect((await get(second.match(/src="(\/assets\/map\/index-[\w-]+\.js)"/)![1])).status).toBe(200)
    expect(await (await get("/sw.js")).text()).toMatch(/^\/\/ Map release 1\n/)
    expect(fixture.publishMap({ code: true })! > release).toBe(true)
    fixture.publishMap()
    expect(await (await get("/map/")).text()).toBe(first)
  })
})

test("the build's data gives a grid of what it has, an ordinary and an odd one of each kind, and says what it lacks", () => {
  expect(place.isOdd).toBe(false)
  expect(grid.length + lacking.length * 2).toBeGreaterThanOrEqual(lacking.length * 2 + 2)
  for (const { kind, name, path, isOdd } of grid) {
    expect(path, `${kind} ${name}`).toMatch(kind === "laundry" ? /^\/laundry\/[\w-]+\/$/ : /^\/map\/\w+\/\S+$/)
    expect(things[kind][isOdd ? "odd" : "ordinary"]!.name).toBe(name)
  }
  for (const kind of lacking)
    expect(things[kind]).toEqual({ ordinary: undefined, odd: undefined })
  for (const { ordinary, odd } of Object.values(things))
    if (ordinary && odd)
      expect(odd.name).not.toBe(ordinary.name)
})

test("the build's data as of now is as the app reads it: events from the next hour, a term under way, menus from today, and a room's machines", () => {
  const now = Date.now()
  const events = v.parse(EventsData, shiftedEvents(now))
  expect(events.events.every(({ start }, i) => start > now && start === events.events[0].start + i * HOUR)).toBe(true)
  expect(events.events[0]?.start ?? now).toBeLessThanOrEqual(now + HOUR)

  const term = shiftedTerm(now)
  if (term) {
    const { terms: [entry] } = v.parse(CoursesIndex, term.index)
    expect(entry.from <= localDay(now) && localDay(now) <= entry.to || entry.sections === 0).toBe(true)
    expect(term.file.sections).toHaveLength(entry.sections)
  }

  const menus = shiftedMenus(now)
  if (menus)
    expect(Object.values(v.parse(MenusIndex, menus).days).flatMap(days => Object.keys(days)).sort()[0]).toBe(localDay(now))

  const room = shiftedRoom(now, ROOMS[0].id)
  expect(room.machines.map(machine => assess(machine, now).state)).toEqual(["free", "running", "done", "out"])
})
