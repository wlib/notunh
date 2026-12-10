// The one camera helper: where something is on screen against the part of the map the sheet leaves in sight. The
// page's own map is reached by an init script, never by a hook in the app, so it's the build's map as shipped:
// `exposeMap(context)` before the page loads (the contexts of support/contexts.mts have it already), `mapReady(page)`
// once it's open, then `settled`, `measure`, and `expectFramed`.
//
// A build from the fixtures (NOTUNH_OFFLINE) has no tiles, so its map never loads: skip what needs the camera there
// with `test.skip(!hasTiles, "the build has no map tiles")` (support/data.mts)

import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test"
import type { Map } from "maplibre-gl"

declare global {
  // The page's own map, once exposeMap's init script has caught it
  var __map: Map | undefined
}

/**
 * The map's panel, a sheet on a phone and a side panel on a desktop: the landmark that holds the campus search, which
 * stays in it under whatever page it shows. Everything that needs the panel finds it here, and only here
 */
export const sheetOf = (page: Page): Locator =>
  page.getByRole("complementary").filter({ has: page.getByRole("combobox", { name: "Search campus", includeHidden: true }) })

/** The marker of the place in focus, and every marker, which the map draws with no role or label to find them by */
const FOCUS  = ".focus-marker"
const MARKER = ".maplibregl-marker"

/**
 * Has every page of a context keep its map as `__map`. MapLibre's Map sets `_canvasContainer` on itself as it's made,
 * and minifying keeps property names, so a setter on Object.prototype catches the instance in any build, then
 * removes itself
 */
export const exposeMap = (context: BrowserContext) =>
  context.addInitScript(() => {
    Object.defineProperty(Object.prototype, "_canvasContainer", {
      configurable: true,
      set(value: unknown) {
        delete (Object.prototype as { _canvasContainer?: unknown })._canvasContainer
        Object.defineProperty(this, "_canvasContainer", { value, writable: true, configurable: true, enumerable: true })
        globalThis.__map = this as Map
      }
    })
  })

/** Waits for the map to have loaded its style and the tiles in view */
export const mapReady = async (page: Page) => {
  await page.waitForFunction(() => globalThis.__map?.loaded() === true)
}

/**
 * Waits until the camera and the sheet are still: the map not moving, and the panel where it was a frame before, for
 * a few frames running. Frames are the page's own, so under a `page.clock` that's paused this never ends
 */
export const settled = (page: Page) =>
  sheetOf(page).evaluate(panel => new Promise<void>(resolve => {
    const FRAMES = 4
    let last = ""
    let still = 0
    const frame = () => {
      const { top, left, width, height } = panel.getBoundingClientRect()
      const now = [top, left, width, height].join()
      still = now === last && globalThis.__map?.isMoving() !== true ? still + 1 : 0
      last = now
      if (still >= FRAMES)
        resolve()
      else
        requestAnimationFrame(frame)
    }
    frame()
  }))

export type Target = "focus" | "trip" | "buses" | "pins" | [lon: number, lat: number]

/** A box on screen, in px from the viewport's top left */
export type Box = { left: number, top: number, right: number, bottom: number }

/** The part of the map in sight, and the side of it the panel covers, none where it's off the map */
export type Area = Box & { side: "top" | "bottom" | "left" | "right" | "none" }

/**
 * Where a target is against the map in sight: the box around it and its center, how far the box is past the area's
 * nearest edge (0 when it's all in sight), how far its center is from the area's, and the zoom; `box` and the rest
 * are missing where there's no such target on the map
 */
export type Measured = { target: string, area: Area, zoom: number, box?: Box, at?: [x: number, y: number], outBy?: number, dx?: number, dy?: number }

/**
 * Measures a target against the map in sight, which is the map's box within the viewport less the panel along the
 * side it covers least: the bottom under a sheet, the left under a side panel.
 *
 * "focus" is the marker of the place in focus; "trip" everything a trip draws (the map's `itinerary` source);
 * "buses" the live buses (its `vehicles` source); "pins" every other marker, as a trip's ends are; and [lon, lat] a
 * point on the ground
 */
export const measure = (page: Page, target: Target): Promise<Measured> =>
  sheetOf(page).evaluate((panelElement, { target, FOCUS, MARKER }) => {
    const map = globalThis.__map
    if (!map)
      throw new Error("The page has no map yet: exposeMap(context) before it loads, and mapReady(page) once it's open")
    const container = map.getContainer().getBoundingClientRect()
    const panel = panelElement.getBoundingClientRect()
    const whole = { left: Math.max(container.left, 0), top: Math.max(container.top, 0), right: Math.min(container.right, innerWidth), bottom: Math.min(container.bottom, innerHeight) }
    const sizeOf = (box: { left: number, top: number, right: number, bottom: number }) =>
      Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top)
    const sides = {
      top:    { ...whole, top: panel.bottom },
      bottom: { ...whole, bottom: panel.top },
      left:   { ...whole, left: panel.right },
      right:  { ...whole, right: panel.left }
    }
    const isCovered = !(panel.right <= whole.left || panel.left >= whole.right || panel.bottom <= whole.top || panel.top >= whole.bottom)
    const side: Area["side"] = isCovered ? (Object.keys(sides) as (keyof typeof sides)[]).reduce((a, b) => sizeOf(sides[a]) >= sizeOf(sides[b]) ? a : b) : "none"
    const area: Area = { ...side === "none" ? whole : sides[side], side }

    type Point = [number, number]
    const centerOf = (element: Element): Point => {
      const rect = element.getBoundingClientRect()
      return [rect.left + rect.width / 2, rect.top + rect.height / 2]
    }
    const project = ([lon, lat]: number[]): Point => {
      const point = map.project([lon, lat])
      return [point.x + container.left, point.y + container.top]
    }
    const coordinatesOf = (geometry: GeoJSON.Geometry): number[][] =>
      geometry.type === "Point" ? [geometry.coordinates] :
      geometry.type === "LineString" || geometry.type === "MultiPoint" ? geometry.coordinates :
      geometry.type === "MultiLineString" || geometry.type === "Polygon" ? geometry.coordinates.flat() :
      geometry.type === "MultiPolygon" ? geometry.coordinates.flat(2) :
      []
    // A GeoJSON source keeps what it was last given, which MapLibre has no public way to read back
    const sourced = (name: string) => {
      const data = (map.getSource(name) as { _data?: { geojson?: GeoJSON.FeatureCollection } & Partial<GeoJSON.FeatureCollection> } | undefined)?._data
      return ((data?.geojson ?? data)?.features ?? []).flatMap(feature => coordinatesOf(feature.geometry)).map(project)
    }
    const isShown = (element: Element) => element.getClientRects().length > 0
    const points =
      target === "focus" ? [...document.querySelectorAll(FOCUS)].filter(isShown).map(centerOf) :
      target === "trip"  ? sourced("itinerary") :
      target === "buses" ? sourced("vehicles") :
      target === "pins"  ? [...document.querySelectorAll(`${MARKER}:not(${FOCUS})`)].filter(isShown).map(centerOf) :
                           [project(target)]
    const measured = { target: typeof target === "string" ? target : target.join(", "), area, zoom: map.getZoom() }
    if (!points.length)
      return measured
    const xs = points.map(([x]) => x)
    const ys = points.map(([, y]) => y)
    const box = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
    const at: Point = [(box.left + box.right) / 2, (box.top + box.bottom) / 2]
    return {
      ...measured,
      box,
      at,
      outBy: Math.max(0, area.left - box.left, box.right - area.right, area.top - box.top, box.bottom - area.bottom),
      dx:    at[0] - (area.left + area.right) / 2,
      dy:    at[1] - (area.top + area.bottom) / 2
    }
  }, { target, FOCUS, MARKER })

/** The part of the map the panel leaves in sight */
export const visibleMapArea = async (page: Page) =>
  (await measure(page, "pins")).area

const rounded = ({ left, top, right, bottom }: Box) =>
  [left, top, right, bottom].map(Math.round).join(", ")

/** A measurement in a line, as a failure says it */
const said = ({ target, area, zoom, box, outBy = 0, dx = 0, dy = 0 }: Measured) =>
  box
    ? `${target} at [${rounded(box)}] is ${outBy > 0 ? `${Math.round(outBy)} px outside` : "inside"} the map in sight [${rounded(area)}] (panel on the ${area.side}), ${Math.round(Math.hypot(dx, dy))} px from its center (${Math.round(dx)}, ${Math.round(dy)}), at zoom ${zoom.toFixed(2)}`
    : `there is no ${target} on the map, at zoom ${zoom.toFixed(2)}`

/**
 * That a target is framed: all of it on the part of the map the panel leaves in sight, and with `center`, its middle
 * within that many px of the middle of that part. Asked again until it holds, each time once the camera and the sheet
 * are still, so a camera yet to start moving is waited for, for as long as `timeout`. Gives what it measured
 */
export const expectFramed = async (page: Page, target: Target, { center, timeout = 15_000 }: { center?: number, timeout?: number } = {}) => {
  let last: Measured | undefined
  await expect(async () => {
    await settled(page)
    last = await measure(page, target)
    const { box, outBy = 0, dx = 0, dy = 0 } = last
    if (!box || outBy > 0.5 || center !== undefined && Math.hypot(dx, dy) > center)
      throw new Error(`Expected ${typeof target === "string" ? target : `[${target.join(", ")}]`} framed${center === undefined ? "" : ` within ${center} px of the center`} on ${new URL(page.url()).pathname}, but ${said(last)}`)
  }).toPass({ timeout })
  return last!
}
