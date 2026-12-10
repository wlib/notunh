// Releases arriving while the map and the dining page are in use, under the real service worker: newer data is shown
// where it is without a reload, newer code reloads only once the page is out of view, and what a person was in the
// middle of is still there after either: what they'd typed, the page, the sheet's detent and scroll, and the trip.
// And the front door, back from the map. The release sequences of the dining page alone are tests/browser/sw.browser.mts'
//
// A page here loads more than once in a context, which a throwaway WebKit context survives only because the worker,
// once active, keeps its storage alive

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { expect, hide, phone, test } from "../support/contexts.mts"
import { directions, search, sheet, thing } from "../support/app.mts"
import { mapReady, sheetOf } from "../support/camera.mts"
import { hasTiles, listedEvent as listed, shiftedEvents, things } from "../support/data.mts"
import { CACHE, cachedRelease, controlled, isMarked, mark, revalidate, startValidating } from "./sw.support.mts"

test.use(phone)

/** How a release of the map's page renames its first placed event, so a page showing it has shown that release's data */
const RENAMED = " (newer)"

/** The map's page published anew with its events as of now, the first placed one renamed or not, and newer code or not */
const publishNow = (fixture: import("../fixture.mts").Fixture, { isRenamed = false, code = false } = {}) =>
  fixture.publishMap({
    code,
    events: () => {
      const shifted = shiftedEvents(Date.now())
      return { ...shifted, events: shifted.events.map(event => event.id === listed?.id && isRenamed ? { ...event, title: event.title + RENAMED } : event) }
    }
  })!

/** A page of the map under the worker, on a release whose events are of now, marked so a reload is known */
const openMap = async (page: Page, fixture: import("../fixture.mts").Fixture, path = "/map/") => {
  const release = publishNow(fixture)
  await open(page, fixture.origin, path)
  await controlled(page)
  await expect.poll(() => cachedRelease(page, "/map/"), { timeout: 20_000 }).toBe(release)
  await expect(search(page).field).toBeAttached()
  await mark(page)
  return release
}

/** Publishes a newer release of the map's page, has the worker find it, and waits until the worker keeps it whole */
const arrive = async (page: Page, fixture: import("../fixture.mts").Fixture, options: Parameters<typeof publishNow>[1]) => {
  const release = publishNow(fixture, options)
  await revalidate(page)
  await expect.poll(() => cachedRelease(page, "/map/"), { timeout: 20_000 }).toBe(release)
  return release
}

/** Takes a page out of view and waits for the reload newer code makes there to be through, the worker in charge again */
const reloadedOutOfView = async (page: Page) => {
  await hide(page).catch(() => {})
  await expect.poll(() => isMarked(page), { timeout: 20_000 }).toBe(false)
  await page.waitForLoadState("load")
  await expect(search(page).field).toBeAttached()
}

/** The part of the sheet that scrolls, scrolled to a place, and where it's scrolled to */
const scroll = (page: Page, to?: number) =>
  sheetOf(page).evaluate((panel, to) => {
    const scrollers = [panel, ...panel.querySelectorAll<HTMLElement>("*")].filter(element => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
    const [scroller] = scrollers
    if (scroller && to !== undefined)
      scroller.scrollTop = to
    return scroller ? Math.round(scroller.scrollTop) : undefined
  }, to)

test("[G-08] newer data arriving while a search is typed is shown under it without a reload, what's typed, the page, and the detent kept", async ({ page, fixture }) => {
  test.skip(!listed, "the build has no placed event that's no game")
  await openMap(page, fixture)
  const home = sheet(page).panel
  await expect(home.getByText(listed!.title, { exact: true }).first()).toBeAttached()
  await search(page).type("Kingsb")
  const detent = await sheet(page).detent()
  const camera = hasTiles ? await page.evaluate(() => globalThis.__map!.getCenter().toArray()) : undefined

  await arrive(page, fixture, { isRenamed: true })
  await expect(home.getByText(listed!.title + RENAMED, { exact: true }).first()).toBeAttached()
  await expect(search(page).field).toHaveValue("Kingsb")
  await search(page).clear.click()
  await expect(home.getByText(listed!.title + RENAMED).filter({ visible: true }).first()).toBeVisible()
  expect(await isMarked(page)).toBe(true)
  expect(await sheet(page).detent()).toBe(detent)
  expect(new URL(page.url()).pathname).toBe("/map/")
  if (camera)
    expect(await page.evaluate(() => globalThis.__map!.getCenter().toArray())).toEqual(camera)
})

test("[G-09] newer code arriving on a place's page waits while it's in view, then reloads once out of view, onto the same page with the newer code", async ({ page, fixture }) => {
  const place = things.place.ordinary!
  await openMap(page, fixture, place.path)
  await expect(thing(page).heading).toHaveText(place.name)
  await arrive(page, fixture, { code: true })
  // In view, the page stays as it is, and looked at again and away from the heading, it's the same document still
  await sheet(page).setDetent("lowered", "tap")
  await sheet(page).setDetent("half", "tap")
  expect(await isMarked(page)).toBe(true)
  await reloadedOutOfView(page)
  expect(new URL(page.url()).pathname).toBe(new URL(place.path, fixture.origin).pathname)
  await expect(thing(page).heading).toHaveText(place.name)
  expect(await page.evaluate(() => [...document.scripts].some(script => /index-MAPRELEASE\d+\.js$/.test(script.src)))).toBe(true)
  // And only the once
  await mark(page)
  await hide(page)
  await expect(thing(page).heading).toHaveText(place.name)
  expect(await isMarked(page)).toBe(true)
})

test("[G-10] two tabs on different pages of the map both show a newer release's data, each once it's looked at again @slow", async ({ context, page, fixture }) => {
  test.skip(!listed, "the build has no placed event that's no game")
  const place = things.place.ordinary!
  await openMap(page, fixture)
  const other = await context.newPage()
  await open(other, fixture.origin, place.path)
  await controlled(other)
  await expect(thing(other).heading).toHaveText(place.name)
  await mark(other)

  await arrive(page, fixture, { isRenamed: true })
  await expect(sheet(page).panel.getByText(listed!.title + RENAMED).filter({ visible: true }).first()).toBeVisible()
  // The other tab is on its place still, and the home under it lists the newer data
  await expect(thing(other).heading).toHaveText(place.name)
  await sheet(other).back.click()
  await expect(sheet(other).panel.getByText(listed!.title + RENAMED).filter({ visible: true }).first()).toBeVisible()
  expect([await isMarked(page), await isMarked(other)]).toEqual([true, true])
  // One cache, with one copy of the map's page and the one before it
  expect(await page.evaluate(async () => (await caches.keys()).filter(name => name.startsWith("app-v")))).toEqual([CACHE])
})

test.describe("newer code's reload out of view", () => {
  test("[SHELL-01] keeps what was typed in the map's search", async ({ page, fixture }) => {
    await openMap(page, fixture)
    await search(page).type("Kingsb")
    await arrive(page, fixture, { code: true })
    expect(await isMarked(page)).toBe(true)
    await expect(search(page).field).toHaveValue("Kingsb")
    await reloadedOutOfView(page)
    // What already holds: the same page, on the newer code
    expect(new URL(page.url()).pathname).toBe("/map/")
    expect(await page.evaluate(() => [...document.scripts].some(script => /index-MAPRELEASE\d+\.js$/.test(script.src)))).toBe(true)
    await expect(search(page).field).toHaveValue("Kingsb")
  })

  test("[SHELL-01] keeps the sheet tall and scrolled where it was @slow", async ({ page, fixture }) => {
    await openMap(page, fixture)
    await sheet(page).setDetent("tall")
    await scroll(page, 400)
    const scrolled = await scroll(page)
    expect(scrolled).toBeGreaterThan(100)
    await arrive(page, fixture, { code: true })
    expect([await sheet(page).detent(), await scroll(page)]).toEqual(["tall", scrolled])
    await reloadedOutOfView(page)
    expect(new URL(page.url()).pathname).toBe("/map/")
    expect(await sheet(page).detent()).toBe("tall")
    expect(await scroll(page)).toBe(scrolled)
  })

  test("[SHELL-01] keeps what was typed into a new event's form @slow", async ({ page, fixture }) => {
    await openMap(page, fixture, "/map/new")
    const panel = sheet(page).panel
    const fields = { what: panel.getByLabel("What", { exact: true }), exactly: panel.getByLabel("Where exactly") }
    await fields.what.fill("Frisbee on the lawn")
    await fields.exactly.fill("by the flagpole")
    await arrive(page, fixture, { code: true })
    await expect(fields.what).toHaveValue("Frisbee on the lawn")
    await reloadedOutOfView(page)
    // What already holds: the form is still the page, open
    expect(new URL(page.url()).pathname).toBe("/map/new")
    await expect(fields.what).toBeVisible()
    await expect(fields.what).toHaveValue("Frisbee on the lawn")
    await expect(fields.exactly).toHaveValue("by the flagpole")
  })

  test("[SHELL-01] keeps what was typed in dining's search @slow", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/dining/")
    await controlled(page)
    const field = page.getByRole("searchbox", { name: "Search for a food or ingredient" })
    await expect.poll(() => cachedRelease(page, "/dining/"), { timeout: 20_000 }).toBeTruthy()
    const first = await cachedRelease(page, "/dining/")
    await field.fill("chick")
    await mark(page)
    await fixture.publish("B")
    await revalidate(page)
    await expect.poll(() => cachedRelease(page, "/dining/"), { timeout: 20_000 }).not.toBe(first)
    await expect(field).toHaveValue("chick")
    await hide(page).catch(() => {})
    await expect.poll(() => isMarked(page), { timeout: 20_000 }).toBe(false)
    await page.waitForLoadState("load")
    // What already holds: the dining page again, on the newer code
    await expect(field).toBeVisible()
    expect(await page.evaluate(() => [...document.scripts].some(script => script.src.includes("index-BBBBBBBB")))).toBe(true)
    await expect(field).toHaveValue("chick")
  })

  test("keeps the trip chosen: Directions is the page still, to the same place @slow", async ({ page, fixture }) => {
    const place = things.place.ordinary!
    await openMap(page, fixture, place.path)
    await thing(page).directions.click()
    await expect(directions(page).to).toHaveValue(place.name)
    const address = page.url()
    await arrive(page, fixture, { code: true })
    await reloadedOutOfView(page)
    expect(page.url()).toBe(address)
    await expect(directions(page).to).toHaveValue(place.name)
    if (hasTiles)
      await mapReady(page)
  })
})

test.describe("the front door", () => {
  test("[SW-03] Back from the map, opened from the front door on a first visit, shows the front door again", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/")
    const door = page.getByRole("heading", { level: 1, name: "notunh" })
    await expect(door).toBeVisible()
    await page.getByRole("link", { name: /Open the map/ }).click()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await expect(search(page).field).toBeVisible()
    await page.goBack()
    // What already holds: Back leaves the map for the site's own page before it
    await expect.poll(() => new URL(page.url()).origin).toBe(fixture.origin)
    await expect(page).toHaveURL(`${fixture.origin}/`, { timeout: 5000 })
    await expect(door).toBeVisible()
  })

  test("[SW-04] a second visit's picture is asked after and not downloaded again", async ({ persistentContext, fixture }) => {
    const front = await startValidating(fixture.origin)
    try {
      const page = persistentContext.pages()[0]
      await open(page, front.origin, "/")
      await controlled(page)
      const picture = page.getByRole("img").first()
      await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
      const isPicture = ({ path }: { path: string }) => /^\/home\/map-\d+\.webp$/.test(path)
      // What already holds: the first visit downloaded it, once, though the worker may ask after it again to keep it
      expect(front.sent.filter(isPicture).filter(({ status }) => status !== 304).map(({ status }) => status)).toEqual([200])
      const before = front.sent.length
      const again = await persistentContext.newPage()
      await open(again, front.origin, "/")
      await controlled(again)
      await expect.poll(() => again.getByRole("img").first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
      await again.waitForLoadState("networkidle")
      expect(front.sent.slice(before).filter(isPicture).filter(({ status }) => status !== 304)).toEqual([])
    }
    finally {
      await front.close()
    }
  })
})

test.describe("a page of the map that isn't the home", () => {
  test.use({ serviceWorkers: "block" })

  test("[SW-06] never shows the home's title on its way to its own", async ({ page, fixture }) => {
    // The heading in sight, sampled every frame and every 25 ms from before the page's first byte
    await page.addInitScript(() => {
      const seen: string[] = []
      Object.assign(window, { __headings: seen })
      const sample = () => {
        const heading = [...document.querySelectorAll("h1")].find(h1 => h1.checkVisibility?.({ visibilityProperty: true }) ?? h1.getClientRects().length > 0)
        const text = heading?.textContent?.replace(/\s+/g, " ").trim()
        if (text && seen.at(-1) !== text)
          seen.push(text)
      }
      setInterval(sample, 25)
      new MutationObserver(sample).observe(document, { childList: true, subtree: true, characterData: true })
    })
    await open(page, fixture.origin, "/map/buses")
    await expect(sheet(page).heading).toHaveText("Buses")
    const seen = await page.evaluate(() => (window as unknown as { __headings: string[] }).__headings)
    // What already holds: the page ends on its own heading, and was watched on its way there
    expect(seen.at(-1)).toBe("Buses")
    expect(seen.filter(text => /^notunh\s*\/?\s*Map$/.test(text)), `headings in sight, in order: ${seen.join(" → ")}`).toEqual([])
  })
})
