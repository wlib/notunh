// The map's pages, links, and taps, from the build's own places: a tap on a building, a lot, a café, or the stop
// shown opens or keeps the right page; focus follows a page as it opens and returns as it closes; the search comes
// before the map's controls; a page's scroll outlives a reload; the tab's title names the page; a building's photos
// load at the strip's size, open a viewer that Back closes and the arrow keys move, and are named when they fail; a
// building lists what's inside it; a town has a page; an event posted from a cold link leaves Back within the map;
// and the map loads without a warning

import { open } from "../fixture.mts"
import { slug } from "../../../src/shared/slug.mts"
import { urlOf } from "../../../src/map/link.mts"
import { directions, search, sheet, thing } from "../support/app.mts"
import { mapReady, measure, settled } from "../support/camera.mts"
import { desktop, expect, phone, routed, test } from "../support/contexts.mts"
import { hasTiles, routeEvents, things } from "../support/data.mts"
import { eventForm } from "./pin.support.mts"
import { PIXEL, focusOf, inside, photos, pictured, places, scrolled, shop } from "./map.support.mts"

const { place, stop, area, dining } = things

test.describe("on a phone", () => {
  test.use({ ...phone, serviceWorkers: "block" })

  //#region Taps on the map, which a build without tiles can't draw

  test("[MAP-01] a tap inside a building at the zoom the map opens at opens the building's page, not Directions to something near it", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    const buildings = [place.ordinary!, things.profile.ordinary!, things.dining.ordinary!, things.chapter.ordinary!].filter(Boolean)
    await open(page, fixture.origin)
    await mapReady(page)
    await sheet(page).setDetent("lowered")
    const openedBy: Record<string, string> = {}
    for (const { name, at } of buildings) {
      const spot = await measure(page, at!)
      if (spot.outBy)
        continue
      await page.mouse.click(...spot.at!)
      await expect(page).not.toHaveURL(`${fixture.origin}/map/`)
      openedBy[name] = new URL(page.url()).pathname
      await sheet(page).back.click()
      await expect(page).toHaveURL(`${fixture.origin}/map/`)
      await sheet(page).setDetent("lowered")
    }
    expect(Object.keys(openedBy).length).toBeGreaterThan(0)
    expect(openedBy).toEqual(Object.fromEntries(Object.keys(openedBy).map(name => [name, urlOf({ kind: "place", name })])))
  })

  for (const [what, found] of [["a parking area", area.ordinary], ["a café", shop && { name: shop.name, path: urlOf({ kind: "place", name: shop.name }), at: shop.at }]] as const)
    test(`[MAP-02] a tap on ${what} on the map opens its page, not a pin named for something else`, async ({ page, fixture }) => {
      test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
      test.skip(!found?.at, `the build has no such thing as ${what}`)
      // Its own page frames it close; back on the home, it's still where it was
      await open(page, fixture.origin, found!.path)
      await mapReady(page)
      await expect(thing(page).heading).toContainText(found!.name)
      await sheet(page).back.click()
      await expect(page).toHaveURL(`${fixture.origin}/map/`)
      await settled(page)
      await page.mouse.click(...(await measure(page, found!.at!)).at!)
      await expect(page).toHaveURL(fixture.origin + found!.path)
    })

  test("[MAP-15] a tap on the marker of the stop whose page is shown changes nothing", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    await open(page, fixture.origin, stop.ordinary!.path)
    await mapReady(page)
    await expect(thing(page).heading).toHaveText(stop.ordinary!.name)
    await settled(page)
    const length = await page.evaluate(() => history.length)
    for (let taps = 0; taps < 2; taps++) {
      await page.mouse.click(...(await measure(page, stop.ordinary!.at!)).at!)
      await settled(page)
    }
    await expect(thing(page).heading).toHaveText(stop.ordinary!.name)
    await expect(sheet(page).back).toHaveAccessibleName("Back to Map")
    expect(await page.evaluate(() => history.length)).toBe(length)
  })

  test("[MAP-19] the map loads without a warning of an image it couldn't find, zoomed in on campus too", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    const warned: string[] = []
    page.on("console", message => /could not be loaded/.test(message.text()) && warned.push(message.text()))
    await open(page, fixture.origin)
    await mapReady(page)
    await settled(page)
    // Close enough for the base map's points of interest, offices and bicycle racks among them, as a person zooms in
    await page.evaluate(([lon, lat]) => globalThis.__map!.jumpTo({ zoom: 17, center: [lon, lat] }), place.ordinary!.at!)
    await mapReady(page)
    await settled(page)
    expect(warned).toEqual([])
  })

  //#endregion

  //#region Focus, scroll, and the title

  /** What opens a page from the home: You beside the search, and Campus's lines, each by how its name starts */
  const OPENERS = ["You", "Dining", "Buses", "Clubs & activities", "Sports", "Phone numbers", "Full term"]

  test("[MAP-03] a page opened from the home takes the keyboard's focus, and Back returns it to what opened the page", async ({ page, fixture }) => {
    await routeEvents(page, Date.now())
    await open(page, fixture.origin)
    const went: Record<string, { opened: string, back: boolean }> = {}
    for (const name of OPENERS) {
      const opener = sheet(page).panel.getByRole("button", { name: new RegExp(`^${name}\\b`) }).first()
      await opener.focus()
      await expect(opener).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(page).not.toHaveURL(`${fixture.origin}/map/`)
      await expect(sheet(page).back).toBeVisible()
      const opened = await focusOf(page)
      await sheet(page).back.click()
      await expect(page).toHaveURL(`${fixture.origin}/map/`)
      await expect(opener).toBeVisible()
      went[name] = { opened, back: await opener.evaluate(element => element === document.activeElement) }
    }
    expect(went).toEqual(Object.fromEntries(OPENERS.map(name => [name, { opened: "sheet", back: true }])))
  })

  test("a page's scroll is kept as another opens over it, and Back returns to it; opened anew it starts at its top", async ({ page, fixture }) => {
    await routeEvents(page, Date.now())
    await open(page, fixture.origin)
    const line = sheet(page).panel.getByRole("button", { name: /^Phone numbers\b/ })
    await line.scrollIntoViewIfNeeded()
    const left = await scrolled(page)
    expect(left).toBeGreaterThan(100)
    await line.click()
    await expect(thing(page).heading).toHaveText("Phone numbers")
    expect(await scrolled(page)).toBe(0)
    await page.goBack()
    await expect(line).toBeVisible()
    await expect.poll(() => scrolled(page)).toBeCloseTo(left, -1)
  })

  test("[MAP-05] a page's scroll outlives a reload: Back after one returns to where the page was left", async ({ persistentContext, fixture }) => {
    // Reloaded, so in a context that keeps what the first load wrote, as a phone does
    const page = persistentContext.pages()[0]
    await routeEvents(page, Date.now())
    await open(page, fixture.origin)
    const line = sheet(page).panel.getByRole("button", { name: /^Phone numbers\b/ })
    await line.scrollIntoViewIfNeeded()
    const left = await scrolled(page)
    expect(left).toBeGreaterThan(100)
    await line.click()
    await expect(thing(page).heading).toHaveText("Phone numbers")
    await page.reload()
    await expect(thing(page).heading).toHaveText("Phone numbers")
    await page.goBack()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await expect(line).toBeVisible()
    await expect.poll(() => scrolled(page), { timeout: 3000 }).toBeCloseTo(left, -1)
  })

  test("[MAP-07] the tab's title names the page shown, and is the map's own again on the home", async ({ page, fixture }) => {
    await open(page, fixture.origin)
    const home = await page.title()
    await search(page).type(place.ordinary!.name)
    await search(page).pick(place.ordinary!.name)
    await expect(thing(page).heading).toHaveText(place.ordinary!.name)
    await sheet(page).back.click()
    await search(page).type(place.odd!.name)
    await search(page).pick(place.odd!.name)
    await expect(thing(page).heading).toHaveText(place.odd!.name)
    await expect(page).toHaveTitle(new RegExp(place.odd!.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), { timeout: 3000 })
    expect(await page.title()).not.toContain(place.ordinary!.name)
    // Back once, as the sheet's Back took the first place out of the history
    await page.goBack()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await expect(page).toHaveTitle(home)
  })

  //#endregion

  //#region A building's photos

  const [first, second] = pictured

  test("[G-41] a building's photos are named by their captions, and a tap on one opens a viewer that Close puts away", async ({ page, fixture }) => {
    test.skip(!first, "the build has no building with photos")
    await routed(page, "**/api/photo?*", route => route.fulfill({ body: PIXEL, contentType: "image/png" }))
    await open(page, fixture.origin, first.path)
    const { strip, viewer, close } = photos(page)
    await expect(strip).toHaveCount(first.captions.length)
    for (const [i, caption] of first.captions.entries())
      await expect(strip.nth(i)).toHaveAccessibleName(caption)
    // By the keyboard, as WebKit focuses no button a click presses
    await strip.first().focus()
    await page.keyboard.press("Enter")
    await expect(viewer).toBeVisible()
    await expect(close).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(viewer).toBeHidden()
    await expect(strip.first()).toBeFocused()
  })

  test("a building's page loads its photos at the strip's size, and the viewer's only once it opens", async ({ page, fixture, browserName }) => {
    test.skip(!first, "the build has no building with photos")
    const widths: string[] = []
    await routed(page, "**/api/photo?*", route => {
      widths.push(new URL(route.request().url()).searchParams.get("w")!)
      return route.fulfill({ body: PIXEL, contentType: "image/png" })
    })
    await open(page, fixture.origin, first.path)
    const { strip, viewer } = photos(page)
    await expect(strip).toHaveCount(first.captions.length)
    // The first of the strip is asked for at once, and whatever else a closed viewer would ask for has been by then
    await expect.poll(() => widths).toContain("500")
    await expect.poll(() => strip.first().getByRole("img").evaluate((img: HTMLImageElement) => img.complete)).toBe(true)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const before = [...widths]
    await strip.first().click()
    await expect(viewer).toBeVisible()
    await expect.poll(() => widths).toContain("1280")
    expect(before.filter(width => width !== "500")).toEqual([])
  })

  test("[MAP-09] Back with the photo viewer open closes it, and stays on the building", async ({ page, fixture }) => {
    test.skip(!first, "the build has no building with photos")
    await page.route("**/api/photo?*", route => route.fulfill({ body: PIXEL, contentType: "image/png" }))
    await open(page, fixture.origin, place.ordinary!.path)
    await expect(thing(page).heading).toHaveText(place.ordinary!.name)
    await sheet(page).back.click()
    await search(page).type(first.name)
    await search(page).pick(first.name)
    await expect(page).toHaveURL(fixture.origin + first.path)
    const { strip, viewer } = photos(page)
    await strip.first().click()
    await expect(viewer).toBeVisible()
    await page.goBack()
    await expect(viewer).toBeHidden({ timeout: 3000 })
    await expect(page).toHaveURL(fixture.origin + first.path)
  })

  test("[MAP-09] the right arrow key moves the photo viewer to the next photo", async ({ page, fixture }) => {
    const several = pictured.find(({ captions }) => captions.length > 1)
    test.skip(!several, "the build has no building with two photos")
    await page.route("**/api/photo?*", route => route.fulfill({ body: PIXEL, contentType: "image/png" }))
    await open(page, fixture.origin, several!.path)
    const { strip, viewer, slide } = photos(page)
    await strip.first().click()
    await expect(viewer).toBeVisible()
    await expect.poll(slide).toBeCloseTo(0, 1)
    await page.keyboard.press("ArrowRight")
    await expect.poll(slide, { timeout: 3000 }).toBeCloseTo(1, 1)
  })

  test("[MAP-18] a photo that fails to load leaves its button named by its caption", async ({ page, fixture }) => {
    test.skip(!first, "the build has no building with photos")
    const failed = await routed(page, "**/api/photo?*", route => route.fulfill({ status: 404, body: "Not found" }))
    await open(page, fixture.origin, first.path)
    const { strip } = photos(page)
    await expect(strip).toHaveCount(first.captions.length)
    await expect.poll(failed.fired).toBeGreaterThan(0)
    await expect(strip.first().getByRole("img", { includeHidden: true })).toBeHidden()
    for (const [i, caption] of first.captions.entries())
      await expect(strip.nth(i)).toHaveAccessibleName(caption, { timeout: 3000 })
  })

  test("[G-26] a building opened before another's photos have loaded shows its own photos, by their captions", async ({ page, fixture }) => {
    test.skip(!second, "the build has fewer than two buildings with photos")
    const held: (() => Promise<void>)[] = []
    await routed(page, "**/api/photo?*", route => void held.push(() => route.fulfill({ body: PIXEL, contentType: "image/png" }).catch(() => {})))
    await open(page, fixture.origin, first.path)
    await expect(thing(page).heading).toHaveText(first.name)
    await expect.poll(() => held.length).toBeGreaterThan(0)
    await sheet(page).back.click()
    await search(page).type(second.name)
    await search(page).pick(second.name)
    await expect(thing(page).heading).toHaveText(second.name)
    await Promise.all(held.map(answer => answer()))
    const { strip } = photos(page)
    await expect(strip).toHaveCount(second.captions.length)
    await expect(strip.first()).toHaveAccessibleName(second.captions[0])
  })

  //#endregion

  //#region Places and links

  test("[MAP-12] a building's page lists the places inside it, each opening its own page", async ({ page, fixture }) => {
    test.skip(!inside, "the build has no shop or office inside a building's outline")
    await open(page, fixture.origin, urlOf({ kind: "place", name: inside.building.name }))
    await expect(thing(page).heading).toHaveText(inside.building.name)
    await expect(thing(page).directions).toBeVisible()
    const listed = sheet(page).panel.getByRole("button", { name: inside.place.name }).or(sheet(page).panel.getByRole("link", { name: inside.place.name })).first()
    await expect(listed).toBeVisible({ timeout: 3000 })
    await listed.click()
    await expect(page).toHaveURL(fixture.origin + urlOf({ kind: "place", name: inside.place.name }))
  })

  test("[MAP-13] a town has a page, with Directions and Share", async ({ page, fixture }) => {
    test.fail()
    // A town the buses go to, which no place of the map's is named for
    const town = ["Dover", "Newmarket", "Portsmouth"].find(town => !places.some(({ name }) => name === town))
    test.skip(!town, "the map has a place by each town's name already")
    await open(page, fixture.origin, urlOf({ kind: "place", name: town! }))
    await expect(sheet(page).back).toBeVisible()
    await expect(thing(page).heading).toHaveText(town!, { timeout: 3000 })
    await expect(thing(page).share).toBeVisible()
    await expect(thing(page).directions).toBeVisible()
  })

  test("[G-33] a link to a dining hall's directions opens Directions there, and drops what it asked from the address", async ({ persistentContext, fixture }) => {
    test.skip(!dining.ordinary, "the build has no dining hall")
    // Loaded twice, so in a context that keeps what the first load wrote, as a phone does
    const page = persistentContext.pages()[0]
    await open(page, fixture.origin, `/map/?to=dining/${slug(dining.ordinary!.name)}`)
    await expect(directions(page).to).toHaveValue(dining.ordinary!.name)
    await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
    await page.reload()
    await expect(directions(page).to).toHaveValue(dining.ordinary!.name)
  })

  //#endregion
})

test.describe("on a desktop", () => {
  test.use({ ...desktop, serviceWorkers: "block" })

  test("[MAP-04] the first Tab from a fresh map lands in the panel, or on a link that skips to it", async ({ page, fixture }) => {
    await open(page, fixture.origin)
    await expect(search(page).field).toBeVisible()
    await page.keyboard.press("Tab")
    const landed = await page.evaluate(() => {
      const active = document.activeElement
      return { tag: active?.tagName, isSkip: active instanceof HTMLAnchorElement && /skip/i.test(active.textContent ?? "") }
    })
    expect(landed.tag).not.toBe("BODY")
    expect(landed.isSkip || await focusOf(page) === "sheet").toBe(true)
  })
})

test.describe("with the Worker", () => {
  test.use({ ...phone, hasWorker: true })

  test("[MAP-17] Back from an event posted from the new event's own link stays in the map", async ({ page, fixture }) => {
    await open(page, fixture.origin, urlOf({ kind: "new", place: place.ordinary!.name }))
    const form = eventForm(page)
    await expect(form.heading).toHaveText("New event")
    await form.what.fill("Cold link pickup game")
    await form.tomorrow().click()
    await form.post.click()
    await expect(page).toHaveURL(/\/map\/event\//)
    await expect(thing(page).heading).toHaveText("Cold link pickup game")
    await expect(sheet(page).back).toBeVisible()
    // The browser's own Back, as a swipe from the edge is
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`^${fixture.origin}/map/`), { timeout: 3000 })
  })
})
