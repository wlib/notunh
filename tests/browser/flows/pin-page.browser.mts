// An event's page as time passes and as its words try it: one of UNH's before, during, and after it's on, and one
// placed at the whole campus, each against events and places made for now; and people's own, against the Worker's
// app: text that would turn the page's own words around, a long title as Back says it, and an event long over, by the
// Worker's clock, moved on and put back. What already works is asserted first, so a known bug fails on the bug alone

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { expect, phone, routed, test } from "../support/contexts.mts"
import { sheet } from "../support/app.mts"
import { named, patternOf, shiftedEvents, things } from "../support/data.mts"
import { type Event, LINGER, SHORT, pinPath } from "../../../src/social/event.mts"
import { urlOf } from "../../../src/map/link.mts"
import { CAMPUS } from "../../../src/places/durham.mts"
import { HOUR } from "../../../src/shared/time.mts"
import { newPin, onWorkersClock, pinPage, someone, workerNow } from "./pin.support.mts"

test.use(phone)

/** Directions, which says when to leave where there's time to */
const directions = (page: Page) =>
  sheet(page).panel.getByRole("button", { name: /^Directions/ })

test.describe("one of UNH's events", () => {
  // The events and places are a route's, which a service worker in control would hide from WebKit
  test.use({ serviceWorkers: "block" })

  const building = things.place.ordinary

  /** An event of UNH's calendar at a place, an hour long from the next whole hour after `now`, and its page answered with it alone */
  const listed = async (page: Page, now: number, place: string) => {
    const [event] = shiftedEvents(now, [{ id: "25live:1000001", title: "Community Skate Party", start: 0, end: 0, place, where: "Main floor", source: "25live", url: "https://example.org/skate" } satisfies Event]).events
    await routed(page, patternOf("events"), route => route.fulfill({ json: { fetched: now, events: [event], orgs: [], games: [] } }))
    return event
  }

  test("an event to come says when and where, with Directions there", async ({ page, fixture }) => {
    test.skip(!building, "the build has no building")
    const now = Date.now()
    const event = await listed(page, now, building!.name)
    await page.clock.setFixedTime(now)
    await open(page, fixture.origin, urlOf({ kind: "event", id: event.id }))
    await expect(sheet(page).heading).toHaveText(event.title)
    await expect(sheet(page).panel).toContainText(building!.name)
    await expect(directions(page)).toBeVisible()
    await expect(sheet(page).panel).not.toContainText(/\b(ended|on now)\b/i)
  })

  test("[PIN-17] an event under way says it's on now", async ({ page, fixture }) => {
    test.skip(!building, "the build has no building")
    const event = await listed(page, Date.now(), building!.name)
    await page.clock.setFixedTime(event.start + HOUR / 2)
    await open(page, fixture.origin, urlOf({ kind: "event", id: event.id }))
    await expect(sheet(page).heading).toHaveText(event.title)
    // As read, the page's lines apart, as text content runs one line's last word into the next's first
    await expect(sheet(page).panel).toContainText(/\bon now\b/i, { useInnerText: true })
  })

  test("[PIN-17] an event that's over says it ended, and offers no Directions", async ({ page, fixture }) => {
    test.skip(!building, "the build has no building")
    const event = await listed(page, Date.now(), building!.name)
    // Within the two hours it's still listed for, as people run late
    await page.clock.setFixedTime(event.end + LINGER / 2)
    await open(page, fixture.origin, urlOf({ kind: "event", id: event.id }))
    await expect(sheet(page).heading).toHaveText(event.title)
    await expect.soft(sheet(page).panel).toContainText(/\b(ended|over)\b/i, { useInnerText: true })
    await expect(directions(page)).toHaveCount(0)
  })

  test("[PIN-26] an event placed at the whole university is somewhere on campus still to say, with no walk there and no Directions", async ({ page, fixture }) => {
    const WHOLE = "University of New Hampshire"
    const gazetteer = named<{ places: { name: string }[] }>("gazetteer")
    test.skip(!gazetteer, "the build has no gazetteer")
    // The campus as the gazetteer has it where the build's is the real one: one place, at its middle
    if (!gazetteer!.places.some(({ name }) => name === WHOLE))
      await routed(page, patternOf("gazetteer"), route => route.fulfill({ json: { ...gazetteer, places: [...gazetteer!.places, { name: WHOLE, kind: "university", at: [CAMPUS.lon, CAMPUS.lat], extent: [CAMPUS.lon - 0.01, CAMPUS.lat - 0.01, CAMPUS.lon + 0.01, CAMPUS.lat + 0.01] }] } }))
    const now = Date.now()
    const event = await listed(page, now, WHOLE)
    await page.clock.setFixedTime(now)
    await open(page, fixture.origin, urlOf({ kind: "event", id: event.id }))
    await expect(sheet(page).heading).toHaveText(event.title)
    await expect(sheet(page).panel).toContainText("Main floor")
    // As read, as the home beneath the page, hidden, has walks of its own, as to a hall serving now
    await expect.soft(sheet(page).panel).not.toContainText(/min walk/, { useInnerText: true })
    await expect(directions(page)).toHaveCount(0)
  })
})

test.describe("one of people's own", () => {
  test.use({ hasWorker: true })

  /** The text nodes under an element that hold a control turning text's direction, outside anything that keeps it to itself */
  const unisolated = (page: Page) =>
    page.locator("body").evaluate(body => {
      const found: string[] = []
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        if (/[‪-‮⁦-⁩]/.test(node.textContent ?? "") && !node.parentElement?.closest("bdi, [dir=auto]"))
          found.push(node.parentElement?.tagName ?? "")
      return found
    })

  for (const where of ["on the map", "at its link"] as const)
    test(`[PIN-09] an event's text that turns direction is kept to itself ${where}, so the page's own words after it read in order`, async ({ fixture, context }) => {
      const host = someone(fixture.origin)
      const now = await onWorkersClock(context, fixture.origin)
      const pin = await host.call("makePin", newPin(now, { title: `Picnic ‮by the pond`, where: `‮the far side`, description: `Bring a ⁧blanket` }))
      const page = await context.newPage()
      await open(page, fixture.origin, where === "on the map" ? urlOf({ kind: "event", id: pin.id }) : pinPath(pin.id))
      await expect(page.getByRole("heading", { name: /Picnic/ })).toBeVisible()
      await expect(page.getByText(/the far side/).first()).toBeVisible()
      // Taken out by the Worker, or each kept in an element of its own direction
      expect(await unisolated(page)).toEqual([])
    })

  test("[PIN-12] Back from an event's form says its title on one line, however long", async ({ fixture, context }) => {
    const host = someone(fixture.origin)
    const now = await onWorkersClock(context, fixture.origin)
    await host.uses(context)
    const title = "Knit-a-thon and yarn swap extravaganza for all levels, with tea and cake after".padEnd(SHORT, "!").slice(0, SHORT)
    const pin = await host.call("makePin", newPin(now, { title }))
    const page = await context.newPage()
    await open(page, fixture.origin, urlOf({ kind: "event", id: pin.id }))
    await expect(sheet(page).heading).toHaveText(title)
    await pinPage(page).edit.click()
    await expect(sheet(page).heading).toHaveText("Edit event")
    await expect(sheet(page).back).toBeVisible()
    const lines = await sheet(page).back.evaluate(back => {
      // Its words alone, as the chevron before them is as tall as a capital, not the line
      const range = document.createRange()
      range.setStartAfter(back.querySelector(".icon")!)
      range.setEnd(back, back.childNodes.length)
      return new Set([...range.getClientRects()].filter(({ width }) => width > 0).map(({ top }) => Math.round(top / 4))).size
    })
    expect(lines).toBe(1)
  })

  test("[PIN-18] an event two hours past its end, by the Worker's clock, is gone from its page, which offers no Going", async ({ fixture, worker, context }) => {
    const host = someone(fixture.origin)
    const now = await workerNow(fixture.origin)
    const pin = await host.call("makePin", newPin(now, { times: [{ start: now + 20 * 60_000, end: now + 40 * 60_000 }] }))
    const ahead = pin.end + LINGER + 60_000 - now
    const move = (by: number) => fetch(`${worker!.origin}/__clock?by=${by}`, { method: "POST" })
    await move(ahead)
    try {
      await onWorkersClock(context, fixture.origin)
      const page = await context.newPage()
      await open(page, fixture.origin, urlOf({ kind: "event", id: pin.id }))
      await expect(sheet(page).heading).toBeVisible()
      await expect(sheet(page).heading).toHaveText("This event is gone.")
      await expect(pinPage(page).going).toHaveCount(0)
    }
    finally {
      // The Worker is every spec's of this run, so its clock is put back
      await move(-ahead)
    }
  })

  test("an event an hour past its end is still read, as people run late", async ({ fixture, worker, context }) => {
    const host = someone(fixture.origin)
    const now = await workerNow(fixture.origin)
    const pin = await host.call("makePin", newPin(now, { times: [{ start: now + 20 * 60_000, end: now + 40 * 60_000 }] }))
    const ahead = pin.end + LINGER / 2 - now
    const move = (by: number) => fetch(`${worker!.origin}/__clock?by=${by}`, { method: "POST" })
    await move(ahead)
    try {
      await onWorkersClock(context, fixture.origin)
      const page = await context.newPage()
      await open(page, fixture.origin, urlOf({ kind: "event", id: pin.id }))
      await expect(sheet(page).heading).toHaveText(pin.title)
      await expect(pinPage(page).going).toBeVisible()
    }
    finally {
      await move(-ahead)
    }
  })
})
