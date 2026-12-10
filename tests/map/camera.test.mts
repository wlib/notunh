import { test, expect } from "vitest"
import fc from "fast-check"
import { type Aim, aimed, coveredPadding, metersPerPixel } from "../../src/map/render/camera.mts"

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height })

const viewport = fc.record({ width: fc.integer({ min: 300, max: 2000 }), height: fc.integer({ min: 400, max: 1400 }) })

/** The margin kept at each end of the axis the panel covers along, of the room it leaves there: a quarter of it at most */
const keptOf = (margin: number, room: number) =>
  expect.closeTo(Math.min(margin, room / 4), 6)

test("a bottom sheet pads the bottom by what it covers", () =>
  fc.assert(fc.property(viewport, fc.double({ min: 0.1, max: 0.6, noNaN: true }), ({ width, height }, share) => {
    const padding = coveredPadding(rect(0, 0, width, height), rect(0, height * (1 - share), width, height * share), 48)
    const room = height * (1 - share)
    expect(padding).toEqual({ top: keptOf(48, room), left: 48, right: 48, bottom: expect.closeTo(Math.min(48, room / 4) + height * share, 6) })
  }))
)

test("a side panel pads its side, and a panel off the map pads nothing extra", () =>
  fc.assert(fc.property(viewport, fc.integer({ min: 280, max: 420 }), fc.integer({ min: 0, max: 24 }), ({ width, height }, panelWidth, gap) => {
    fc.pre(panelWidth + gap < width / 2)
    const area = rect(0, 0, width, height)
    const room = width - gap - panelWidth
    expect(coveredPadding(area, rect(gap, gap, panelWidth, height / 2), 48))
      .toEqual({ top: 48, bottom: 48, right: keptOf(48, room), left: expect.closeTo(Math.min(48, room / 4) + gap + panelWidth, 6) })
    expect(coveredPadding(area, rect(width, 0, panelWidth, height), 48))
      .toEqual({ top: 48, bottom: 48, left: 48, right: 48 })
  }))
)

test("the camera moves once as a page opens with somewhere to show, again only for somewhere else, and never as what it shows blinks out and back", () =>
  fc.assert(fc.property(fc.array(fc.record({ view: fc.constantFrom("/map/place/A", "/map/event/e", "/map/directions", "/map/"), target: fc.option(fc.constantFrom("x", "y", "z"), { nil: undefined }) }), { maxLength: 40 }), aims => {
    let held: Aim | undefined
    /** The page shown, and the last place or trip of it the camera went to */
    let view: string | undefined
    let shown: string | undefined
    for (const next of aims) {
      const step = aimed(held, next)
      held = step.held
      if (next.view !== view) {
        view = next.view
        shown = undefined
      }
      const shouldMove = next.target !== undefined && next.target !== shown
      expect(step.move).toBe(shouldMove)
      if (shouldMove)
        shown = next.target
      expect(held.view).toBe(next.view)
    }
  }))
)

test("a page shown again after another moves the camera back to it, and the same aim twice moves it once", () => {
  const first = aimed(undefined, { view: "/map/place/A", target: "a" })
  expect(first.move).toBe(true)
  expect(aimed(first.held, { view: "/map/place/A", target: "a" }).move).toBe(false)
  const away = aimed(first.held, { view: "/map/event/e", target: "e" })
  expect(aimed(away.held, { view: "/map/place/A", target: "a" }).move).toBe(true)
})

/** A sheet over the bottom of a map, or a panel down its left side, covering a share of it, and where it starts short of the edge */
const panelOver = fc.record({
  isSheet: fc.boolean(),
  share:   fc.double({ min: 0.05, max: 0.97, noNaN: true }),
  margin:  fc.integer({ min: 0, max: 64 })
})

test("the padding is the margin across the panel's side, and along it what's covered on that side, and on both ends no more margin than a quarter of the room left", () =>
  fc.assert(fc.property(viewport, panelOver, ({ width, height }, { isSheet, share, margin }) => {
    const area = rect(0, 0, width, height)
    const panel = isSheet ? rect(0, height * (1 - share), width, height * share) : rect(0, 0, width * share, height)
    const length = isSheet ? height : width
    const kept = Math.min(margin, length * (1 - share) / 4)
    const [side, end] = isSheet ? ["bottom", "top"] as const : ["left", "right"] as const
    const across = isSheet ? ["left", "right"] as const : ["top", "bottom"] as const
    const padding = coveredPadding(area, panel, margin)
    expect(padding[side]).toBeCloseTo(kept + share * length, 6)
    expect(padding[end]).toBeCloseTo(kept, 6)
    for (const other of across)
      expect(padding[other]).toBe(margin)
  }))
)

test("a map moved or scrolled on the page pads the same, as the panel is measured against the map and not the screen", () =>
  fc.assert(fc.property(viewport, fc.double({ min: 0.1, max: 0.6, noNaN: true }), fc.integer({ min: -500, max: 500 }), fc.integer({ min: -500, max: 500 }), ({ width, height }, share, dx, dy) => {
    const at = (x: number, y: number) =>
      coveredPadding(rect(x, y, width, height), rect(x, y + height * (1 - share), width, height * share))
    const [here, there] = [at(0, 0), at(dx, dy)]
    for (const side of ["top", "bottom", "left", "right"] as const)
      expect(there[side]).toBeCloseTo(here[side], 6)
  }))
)

test("[CAM-01] whatever of the map the panel covers, the padding leaves some of it to frame in, across and down", () =>
  fc.assert(fc.property(viewport, panelOver, ({ width, height }, { isSheet, share }) => {
    const area = rect(0, 0, width, height)
    const padding = coveredPadding(area, isSheet ? rect(0, height * (1 - share), width, height * share) : rect(0, 0, width * share, height))
    expect(padding.top + padding.bottom).toBeLessThan(height)
    expect(padding.left + padding.right).toBeLessThan(width)
  }))
)

test("a screen pixel spans half the ground a zoom level in, the most at the equator, and 512 of them the world at zoom 0", () =>
  fc.assert(fc.property(fc.double({ min: -80, max: 80, noNaN: true }), fc.double({ min: 0, max: 21, noNaN: true }), (lat, zoom) => {
    expect(metersPerPixel(lat, zoom + 1)).toBeCloseTo(metersPerPixel(lat, zoom) / 2, 6)
    expect(metersPerPixel(lat, zoom)).toBeLessThanOrEqual(metersPerPixel(0, zoom))
    expect(metersPerPixel(0, 0) * 512).toBeCloseTo(40_075_016.686, 3)
  }))
)
