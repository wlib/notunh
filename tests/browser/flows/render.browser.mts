// The map's drawing through what a phone does to it in the wild, from the errors production reports: its WebGL lost
// and given back, as Safari does to a page in the background, a browser with no WebGL at all, and the sheet's every
// move, none of which may throw. A page's own errors are its uncaught ones (`pageerror`), and the ResizeObserver's,
// which browsers report only as an error event on the window

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { search, sheet, thing } from "../support/app.mts"
import { mapReady } from "../support/camera.mts"
import { desktop, expect, phone, test } from "../support/contexts.mts"
import { hasTiles, things } from "../support/data.mts"

const place = things.place.ordinary!

/** Every error a page throws and leaves uncaught, by its message, from before it loads */
const errorsOf = (page: Page) => {
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  return errors
}

/** Has a page keep the error events its window gets, which a ResizeObserver's loop is, though nothing throws it */
const keepWindowErrors = (page: Page) =>
  page.addInitScript(() => {
    const kept: string[] = []
    Object.assign(globalThis, { __windowErrors: kept })
    addEventListener("error", event => void kept.push(event.message))
  })

const windowErrorsOf = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { __windowErrors: string[] }).__windowErrors)

/**
 * The map's WebGL, lost as a phone loses it to a page in the background, or given back: by the extension that lost
 * it, kept on the page, as a lost context gives no extensions
 */
const setContextLost = (page: Page, isLost: boolean) =>
  page.evaluate(isLost => {
    const scope = globalThis as unknown as { __loseContext?: WEBGL_lose_context }
    const canvas = globalThis.__map!.getCanvas()
    if (isLost) {
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl")
      scope.__loseContext = gl!.getExtension("WEBGL_lose_context")!
    }
    return new Promise<void>(resolve => {
      canvas.addEventListener(isLost ? "webglcontextlost" : "webglcontextrestored", () => resolve(), { once: true })
      if (isLost)
        scope.__loseContext!.loseContext()
      else
        scope.__loseContext!.restoreContext()
    })
  }, isLost)

test.describe("on a phone", () => {
  test.use(phone)

  /**
   * The map loaded, its WebGL lost as a phone in the background loses it, a place opened and left meanwhile, and its
   * WebGL given back: gives every error thrown, and the app's sources the map lacks once its style has loaded again
   */
  const loseAndComeBack = async (page: Page, origin: string) => {
    const errors = errorsOf(page)
    await open(page, origin)
    await mapReady(page)
    await setContextLost(page, true)
    // Opening a place shows its marker and hides the map's other labels, and moves what's drawn of you
    await search(page).type(place.name)
    await search(page).pick(place.name)
    await expect(thing(page).heading).toHaveText(place.name)
    await thing(page).back.click()
    await expect(sheet(page).heading).toBeVisible()
    await setContextLost(page, false)
    await page.waitForFunction(() => globalThis.__map?.isStyleLoaded() === true)
    const lacking = await page.evaluate(() => ["events", "buildings", "stops", "routes", "itinerary", "you"].filter(id => !globalThis.__map!.getSource(id)))
    return { errors, lacking }
  }

  test("[CAM-10] a page opened and left while the map's WebGL is lost touches no layer of the style that's gone", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    const { errors } = await loseAndComeBack(page, fixture.origin)
    expect(errors.filter(message => /setLayoutProperty/.test(message))).toEqual([])
  })

  test("[MAP-21] a page opened and left while the map's WebGL is lost sets no source of the style that's gone, and every source is drawn again once it's back", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles, so its map never loads")
    const { errors, lacking } = await loseAndComeBack(page, fixture.origin)
    expect(lacking).toEqual([])
    expect(errors.filter(message => /setData/.test(message))).toEqual([])
  })

  // Not seen here in either engine, so it passes: it guards what was tried until the loop is found
  test("[CAM-11] the sheet dragged to every detent and back, and pages opened over it, never loops its ResizeObserver", async ({ page, fixture }) => {
    await keepWindowErrors(page)
    await open(page, fixture.origin)
    const { setDetent } = sheet(page)
    for (const detent of ["tall", "lowered", "half", "tall", "half"] as const)
      await setDetent(detent)
    await search(page).type(place.name)
    await search(page).pick(place.name)
    await expect(thing(page).heading).toHaveText(place.name)
    await setDetent("tall")
    await thing(page).back.click()
    await setDetent("lowered")
    await page.setViewportSize({ width: 390, height: 700 })
    await setDetent("half")
    expect((await windowErrorsOf(page)).filter(message => /ResizeObserver/.test(message))).toEqual([])
  })

  test("[CAM-12] with no WebGL, the map's page says it can't draw the map, and its search still finds places, with nothing thrown", async ({ page, fixture }) => {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return /webgl/.test(type) ? null : getContext.call(this, type as "2d", ...rest as [])
      } as typeof getContext
    })
    const errors = errorsOf(page)
    await open(page, fixture.origin)
    await expect(sheet(page).heading).toBeVisible()
    await search(page).type(place.name)
    await expect(search(page).option(place.name)).toBeVisible()
    await search(page).pick(place.name)
    await expect(thing(page).heading).toHaveText(place.name)
    expect(errors).toEqual([])
    await expect(page.getByText(/can.t (draw|show) the map|map (isn.t|is not) available/i)).toBeVisible()
  })
})

test.describe("tiles that failed offline", () => {
  test.use({ ...phone, serviceWorkers: "block" })

  test("[LOAD-06] failed campus tiles are requested and drawn on reconnect", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no campus tiles")
    let offline = true
    let failed = 0
    let loaded = 0
    await page.route("**/data/map/tiles/*/campus/**", route => {
      if (offline) {
        failed++
        return route.abort("internetdisconnected")
      }
      loaded++
      return route.continue()
    })
    await open(page, fixture.origin)
    await expect.poll(() => failed).toBeGreaterThan(0)
    await mapReady(page)
    offline = false
    await page.evaluate(() => dispatchEvent(new Event("online")))
    await expect.poll(() => loaded).toBeGreaterThan(0)
    await expect.poll(() => page.evaluate(() => window.__map!.queryRenderedFeatures().some(feature => feature.source === "campus"))).toBe(true)
  })
})

test.describe("on a laptop", () => {
  test.use(desktop)

  test("[CAM-11] the window resized narrow and wide again never loops the map's ResizeObserver", async ({ page, fixture }) => {
    await keepWindowErrors(page)
    await open(page, fixture.origin, place.path)
    await expect(thing(page).heading).toHaveText(place.name)
    for (const width of [1200, 900, 700, 500, 1440])
      await page.setViewportSize({ width, height: 900 })
    await thing(page).back.click()
    await expect(sheet(page).heading).toBeVisible()
    expect((await windowErrorsOf(page)).filter(message => /ResizeObserver/.test(message))).toEqual([])
  })
})

test.describe("a trip planned, then left for the home", () => {
  test.use(phone)

  test("the routes are in their own colors on the home, and again once reopened, and quieter only behind the trip's directions", async ({ page, fixture }) => {
    const isFaded = () =>
      page.evaluate(() => JSON.stringify(globalThis.__map!.getPaintProperty("routes", "line-color")) === JSON.stringify(["get", "faded"]))
    await open(page, fixture.origin, place.path)
    await mapReady(page)
    await sheet(page).panel.getByRole("button", { name: "Directions", exact: true }).first().click()
    await expect.poll(isFaded).toBe(true)
    for (let backs = 0; backs < 2; backs++)
      await sheet(page).panel.getByRole("button", { name: /^Back to / }).click()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await expect.poll(isFaded).toBe(false)
    // The trip's kept for the day, so the map opens with it still planned
    await page.reload()
    await mapReady(page)
    await expect.poll(isFaded).toBe(false)
  })
})

test.describe("the sheet lowered on the home", () => {
  test.use(phone)

  test("still shows the search, whole and above the screen's bottom edge, which brings the sheet back up", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    await sheet(page).setDetent("lowered")
    const field = page.getByRole("combobox", { name: "Search campus" })
    await expect(field).toBeInViewport({ ratio: 1 })
    await expect(page.locator(".home-body")).toHaveCSS("opacity", "0")
    await field.click()
    await expect.poll(() => sheet(page).detent()).not.toBe("lowered")
  })
})
