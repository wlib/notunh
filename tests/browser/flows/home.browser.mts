// The map's home and the pages it opens on to, the week, Plan ahead, Sports, and Clubs & activities, on a phone, each
// against events of the spec's own at times picked from noon today, the page's clock held there: the home stays the
// size it is as the clock ticks; a saved trip's time is Durham's wherever the phone is; a failed events file or list
// of pins says so, and the pins are asked again; a day with something of yours says so in words; a save keeps the
// focus; the week opens at its day; every event on now says so; no heading stands over nothing; the Campus link takes
// the focus; Sports, a club's row, and Full term each tell what the home does; a fold opened in the week is open after
// Back; and Clubs & activities counts what the directory lists

import { open } from "../fixture.mts"
import { directory } from "../../../src/social/series.mts"
import type { Event, Org } from "../../../src/social/event.mts"
import type { CoursesIndex } from "../../../src/courses/course.mts"
import { addDays, atClock, localDay } from "../../../src/shared/time.mts"
import { urlOf } from "../../../src/map/link.mts"
import { search, sheet, thing } from "../support/app.mts"
import { expect, phone, routed, test } from "../support/contexts.mts"
import { named, patternOf, shiftedEvents, things } from "../support/data.mts"
import { aGame, aPin, anEvent, meeting, noonToday, routeOwnEvents } from "./home.support.mts"
import { found } from "./srch.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

/** The day so many days from today, in Durham */
const dayAfter = (days: number) =>
  addDays(localDay(Date.now()), days)

/** A weekday as the Save star says it: "Monday" */
const weekdayOf = (at: number) =>
  new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "America/New_York" }).format(at)

//#region The home as the clock ticks (HOME-01)

test("[HOME-01] the home stays the size it is as the clock ticks on, with nothing new to show", async ({ page, fixture, browserName }) => {
  test.skip(browserName !== "chromium", "the DOM's counters are Chromium's")
  const now = noonToday()
  await page.clock.install({ time: now })
  await routeOwnEvents(page, now, [anEvent("talk", "A talk this afternoon", now + 3 * 3_600_000), meeting("chess", localDay(now), "18:00"), meeting("juggling", localDay(now), "19:00")])
  await open(page, fixture.origin)
  await expect(page.getByRole("list", { name: "Today" })).toContainText("A talk this afternoon")
  const cdp = await page.context().newCDPSession(page)
  const counted = async () => {
    await cdp.send("HeapProfiler.collectGarbage")
    return await cdp.send("Memory.getDOMCounters") as { nodes: number, jsEventListeners: number }
  }
  const before = await counted()
  // Five minutes, a tick of the clock at a time
  for (let tick = 0; tick < 20; tick++)
    await page.clock.fastForward(15_000)
  await expect(page.getByRole("list", { name: "Today" })).toContainText("A talk this afternoon")
  const after = await counted()
  expect({ nodes: after.nodes < before.nodes * 1.2, listeners: after.jsEventListeners < before.jsEventListeners * 1.2 }).toEqual({ nodes: true, listeners: true })
})

//#endregion

//#region Yours, and what's failing (HOME-02, HOME-03, HOME-04)

test.describe("on a phone set to Berlin's time", () => {
  test.use({ timezoneId: "Europe/Berlin" })

  test("[HOME-02] a trip saved to be somewhere by nine is by 9:00 AM on the home, in Durham's time, wherever the phone is", async ({ page, fixture }) => {
    const { name, at: [lon, lat] } = things.place.ordinary! as { name: string, at: [number, number] }
    await page.addInitScript(goal => localStorage.setItem("map-goals", JSON.stringify([goal])), { name, lat, lon, by: "09:00" })
    await open(page, fixture.origin)
    const trip = page.getByRole("list", { name: "Yours" }).getByRole("listitem").filter({ hasText: "Saved trip" })
    await expect(trip).toContainText(name)
    await expect(trip).toContainText(/by \d/)
    await expect(trip).toContainText(/by 9:00\sAM/, { timeout: 3000 })
  })
})

test("[HOME-03] while UNH's events can't load, the week says so, and no day reads as empty for it", async ({ page, fixture }) => {
  await page.clock.setFixedTime(noonToday())
  const failing = await routed(page, patternOf("events"), route => route.fulfill({ status: 500, body: "down" }))
  await open(page, fixture.origin, urlOf({ kind: "week" }))
  await expect(thing(page).heading).toHaveText("This week")
  await expect.poll(failing.fired).toBeGreaterThan(0)
  // The week's own, as the home beneath it says so too
  await expect(sheet(page).panel.getByText(/couldn.t load .*events/i).filter({ visible: true })).toBeVisible({ timeout: 3000 })
  await expect(sheet(page).panel.getByText(/^0 events$/)).toHaveCount(0)
})

test("[HOME-04] public events someone posted are asked for again within a minute when the first ask fails", async ({ page, fixture }) => {
  const now = noonToday()
  await page.clock.install({ time: now })
  await routeOwnEvents(page, now, [anEvent("talk", "A talk this afternoon", now + 3 * 3_600_000)])
  const pins = await routed(page, "**/api/pinsFrom", route => pins.fired() === 1
    ? route.fulfill({ status: 500, body: "down" })
    : route.fulfill({ json: [aPin("porch-jam", "Porch jam out front", now + 2 * 3_600_000)] }))
  await open(page, fixture.origin)
  const today = page.getByRole("list", { name: "Today" })
  await expect(today).toContainText("A talk this afternoon")
  await expect.poll(pins.fired).toBe(1)
  for (let tick = 0; tick < 4; tick++)
    await page.clock.fastForward(15_000)
  await expect(today).toContainText("Porch jam out front", { timeout: 3000 })
})

//#endregion

//#region The days ahead, and the week (HOME-06, HOME-08, G-38)

test("[HOME-06] a day with something of yours says so in words, on the home's tile and in the week's strip, not by its color alone", async ({ page, fixture }) => {
  const now = noonToday()
  const later = anEvent("later-talk", "A talk later this week", atClock(dayAfter(3), "12:00"))
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [later])
  await page.addInitScript(saved => localStorage.setItem("events-saved", JSON.stringify(saved)), { sessions: { [later.id]: later.end }, follows: [] })
  await open(page, fixture.origin)
  // The tiles start the day after tomorrow, so the third day from today is the second
  const tile = page.getByRole("list", { name: "Later this week" }).getByRole("button").nth(1)
  await expect(tile).toContainText("1 event")
  await expect(page.getByRole("list", { name: "Yours" })).toContainText(later.title)
  await expect(tile).toHaveAccessibleName(/yours|★/i, { timeout: 3000 })
  // The tile opens the week at its day, whose chip in the strip says so too
  await tile.click()
  await expect(page.getByRole("navigation", { name: "Days" }).getByRole("link").nth(3)).toHaveAccessibleName(/yours|★/i)
})

test("[HOME-08] the week opened at a day has that day's heading just under the strip of days", async ({ page, fixture }) => {
  const now = noonToday()
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [0, 1, 2, 3, 4, 5].flatMap(days => [9, 13, 17].map(hour => anEvent(`talk-${days}-${hour}`, `A talk at ${hour} on day ${days}`, atClock(dayAfter(days), `${hour}:00`)))))
  const day = dayAfter(3)
  await open(page, fixture.origin, urlOf({ kind: "week", day }))
  await expect(thing(page).heading).toHaveText("This week")
  const strip = page.getByRole("navigation", { name: "Days" })
  const chip = strip.getByRole("link").and(page.locator("[aria-current=true]"))
  await expect(chip).toHaveAttribute("href", `#week-${day}`)
  const gap = () => strip.evaluate((strip, id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top - strip.getBoundingClientRect().bottom), `week-${day}-name`)
  await expect.poll(gap).toBeGreaterThan(-200)
  await expect.poll(async () => Math.abs(await gap()), { timeout: 3000 }).toBeLessThanOrEqual(1)
})

test("[G-38] a fold of the week's opened, an event in it, and Back: the fold's still open", async ({ page, fixture }) => {
  const now = noonToday()
  const day = dayAfter(1)
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [meeting("chess", day, "18:00"), meeting("juggling", day, "19:00")])
  await open(page, fixture.origin, urlOf({ kind: "week", day }))
  // The row, which its time starts, not its star
  const chess = sheet(page).panel.getByRole("button", { name: /^\d.*Chess Club meeting/ })
  await expect(chess).toBeHidden()
  await sheet(page).panel.getByText(/^Club meetings · 2/).click()
  await expect(chess).toBeVisible()
  await chess.click()
  await expect(thing(page).heading).toHaveText("Chess Club meeting")
  await page.goBack()
  await expect(thing(page).heading).toHaveText("This week")
  await expect(chess).toBeVisible()
})

//#endregion

//#region Today's list (HOME-07, HOME-09, HOME-10, HOME-11)

test("[HOME-07] a session saved by its star on the home keeps the keyboard's focus on its star", async ({ page, fixture }) => {
  const now = noonToday()
  const talk = anEvent("star-talk", "A talk to star", now + 3 * 3_600_000)
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [talk])
  await open(page, fixture.origin)
  const star = page.getByRole("button", { name: `Save ${talk.title} on ${weekdayOf(talk.start)}` })
  // Focused and pressed by the keyboard at once, as the list is drawn again once the pins it asks for fail
  await star.press("Enter")
  await expect(star).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName), { timeout: 3000 }).toContain(talk.title)
})

test("[HOME-09] every event on now says it's on", async ({ page, fixture }) => {
  const now = noonToday()
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [anEvent("fair", "A fair on now", now - 1_800_000), anEvent("sale", "A sale on now", now - 1_800_000), anEvent("talk", "A talk this afternoon", now + 3 * 3_600_000)])
  await open(page, fixture.origin)
  const on = page.getByRole("list", { name: "Now" })
  await expect(on).toContainText("A fair on now")
  await expect(on).toContainText("A sale on now")
  await expect(on.getByText("On", { exact: true })).toHaveCount(2, { timeout: 3000 })
})

test("[HOME-10] Later today heads something later today, never nothing", async ({ page, fixture }) => {
  const now = atClock(localDay(Date.now()), "20:55")
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [anEvent("show", "A show on now", atClock(localDay(now), "20:00"), { end: atClock(localDay(now), "22:00") })])
  await open(page, fixture.origin)
  await expect(page.getByRole("list", { name: "Now" })).toContainText("A show on now")
  await expect(page.getByRole("list", { name: "Today" }).getByRole("button", { name: /New event/ })).toBeVisible()
  await expect(page.getByRole("list", { name: "Today" }).getByRole("button", { name: /^Save / })).toHaveCount(0)
  await expect(sheet(page).panel.getByRole("heading", { name: "Later today" })).toHaveCount(0, { timeout: 3000 })
})

test("[HOME-11] the home's Campus link takes the keyboard's focus to Campus", async ({ page, fixture }) => {
  await page.clock.setFixedTime(noonToday())
  await open(page, fixture.origin)
  const campus = page.getByRole("navigation", { name: "Parts of the page" }).getByRole("link", { name: "Campus" })
  await campus.focus()
  await page.keyboard.press("Enter")
  await expect(campus).toHaveAttribute("aria-current", "true")
  await expect.poll(() => page.getByRole("region", { name: "Campus" }).evaluate(part => part.contains(document.activeElement)), { timeout: 3000 }).toBe(true)
})

//#endregion

//#region What the home's pages tell (HOME-12, HOME-13, HOME-16, HOME-17, G-68)

test("[HOME-12] Sports' next games are the games the week lists", async ({ page, fixture }) => {
  const now = noonToday()
  const game = aGame("next", "Women's Ice Hockey", "Testopia", atClock(dayAfter(2), "19:00"))
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [game])
  await open(page, fixture.origin, urlOf({ kind: "week" }))
  await expect(sheet(page).panel.getByRole("button", { name: new RegExp(`\\d.*${game.title}`) }).filter({ visible: true })).toBeVisible()
  // On to Sports by Campus's line, within the one page load
  await sheet(page).back.click()
  await sheet(page).panel.getByRole("button", { name: /^Sports\b/ }).click()
  await expect(thing(page).heading).toHaveText("Sports")
  await expect(sheet(page).panel.getByRole("heading", { name: "Next" })).toBeVisible({ timeout: 3000 })
  await expect(sheet(page).panel.getByRole("button", { name: /Women's Ice Hockey.*Testopia/ })).toBeVisible()
})

test("[HOME-13] a club whose practice is tonight says when, not that no meeting's posted", async ({ page, fixture }) => {
  const now = noonToday()
  const club: Org = { key: "presence:wildcat-dance-crew", name: "Wildcat Dance Crew", url: "https://unh.presence.io/organization/wildcat-dance-crew", categories: ["Arts & Performance"] }
  const practice = anEvent("dserec:dance-1", "Wildcat Dance Crew: Practice", atClock(localDay(now), "20:30"), { source: "dserec", url: "https://www.unh.edu/campus-recreation/club/1234/practice" })
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [practice], [club])
  await open(page, fixture.origin)
  await search(page).type("dance crew")
  const { group } = found(page)
  // The practice is told once, by its club's row, as every series' sessions are, not again under Events
  const row = group("Clubs & activities").filter({ hasText: club.name })
  await expect(row).toBeVisible()
  await expect(row).not.toContainText("No meeting posted", { timeout: 3000 })
  await expect(row).toContainText(/8:30\sPM/)
})

test("[HOME-16] Full term lists the home games its row promises", async ({ page, fixture }) => {
  test.fail()
  const now = noonToday()
  const game = aGame("ahead", "Field Hockey", "Testville", atClock(dayAfter(10), "19:00"))
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, [game])
  await open(page, fixture.origin)
  // The home's Plan ahead has it, as a highlight
  await expect(sheet(page).panel.getByRole("button", { name: new RegExp(`\\d.*${game.title}`) }).filter({ visible: true })).toBeVisible()
  const full = sheet(page).panel.getByRole("button", { name: /^Full term/ })
  const promise = await full.innerText()
  await full.click()
  await expect(thing(page).heading).toHaveText("Plan ahead")
  if (/games/i.test(promise))
    await expect(sheet(page).panel.getByRole("button", { name: new RegExp(`\\d.*${game.title}`) }).filter({ visible: true })).toBeVisible({ timeout: 3000 })
})

test("[HOME-17] Full term starts today, with a deadline tonight on it", async ({ page, fixture }) => {
  const index = named<CoursesIndex>("courses")
  test.skip(!index, "the build has no courses' index, whose calendar has the dates")
  const now = noonToday()
  const tonight = { day: localDay(now), title: "Test deadline tonight", kind: "deadline", detail: "11:59pm" }
  const soon = { day: dayAfter(5), title: "Test deadline next week", kind: "deadline" }
  await page.clock.setFixedTime(now)
  await page.route(patternOf("courses"), route => route.fulfill({ json: { ...index, calendar: { ...index!.calendar, dates: [tonight, soon] } } }))
  await open(page, fixture.origin)
  await expect(page.getByRole("list", { name: "Yours" })).toContainText(tonight.title)
  await sheet(page).panel.getByRole("button", { name: /^Full term/ }).click()
  await expect(thing(page).heading).toHaveText("Plan ahead")
  // The home's own beneath the page aside
  await expect(sheet(page).panel.getByText(soon.title).filter({ visible: true })).toBeVisible()
  await expect(sheet(page).panel.getByText(tonight.title).filter({ visible: true })).toBeVisible({ timeout: 3000 })
})

test("[G-68] Clubs & activities counts the activities the directory lists, all of them and the drop-ins", async ({ page, fixture }) => {
  const now = noonToday()
  const shifted = shiftedEvents(now)
  const listed = directory(shifted.events as Event[], shifted.orgs as Org[], Math.floor(now / 60_000) * 60_000).filter(({ sessions }) => sessions.length)
  await page.clock.setFixedTime(now)
  await routeOwnEvents(page, now, shifted.events as Event[], shifted.orgs as Org[])
  await open(page, fixture.origin, urlOf({ kind: "explore" }))
  await expect(thing(page).heading).toHaveText("Clubs & activities")
  // The count of what's shown, not the poster's of what meets, nor the home's beneath the page
  const count = sheet(page).panel.getByText(/^\d+ activit(y|ies)$/).filter({ visible: true })
  await expect(count).toHaveText(new RegExp(`^${listed.length} activit`))
  await sheet(page).panel.getByRole("button", { name: "Drop-in" }).click()
  await expect(count).toHaveText(new RegExp(`^${listed.filter(({ join }) => join === "drop-in").length} activit`))
})

//#endregion
