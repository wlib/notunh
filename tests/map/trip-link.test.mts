// A trip as a link: Directions' page with where to and when to be there by, which a link carries and gives back

import { test, expect } from "vitest"
import fc from "fast-check"
import { type Page, pageOf, urlOf } from "../../src/map/link.mts"

/** A link's page, read back as the app reads an address */
const readBack = (page: Page) => {
  const url = new URL(urlOf(page), "https://notunh.app")
  return pageOf(url.pathname, url.search)
}

test("Directions' own link is read back as Directions, and anything under it is no page", () => {
  expect(readBack({ kind: "directions" })).toEqual({ kind: "directions" })
  expect(urlOf({ kind: "directions" })).toBe("/map/directions")
  expect(pageOf("/map/directions/somewhere")).toBeUndefined()
})

/** Where a trip goes: a place by its name, or a dropped pin by where it is, to five places as a link would carry it */
const destination = fc.oneof(
  fc.constantFrom("Kingsbury Hall", "Holloway Commons", "Paul College", "AGR ( Alpha Gamma Rho)", "Main Street @ Thompson Hall"),
  fc.tuple(fc.integer({ min: -7_100_000, max: -7_080_000 }), fc.integer({ min: 4_310_000, max: 4_320_000 })).map(([lon, lat]) => `${lat / 1e5},${lon / 1e5}`)
)

/** A time to be there by, to the minute, as a link's field carries one */
const by = fc.option(fc.integer({ min: Date.UTC(2026, 0, 1) / 60_000, max: Date.UTC(2030, 0, 1) / 60_000 }).map(minutes => minutes * 60), { nil: undefined })

test("[TRIP-10] a trip's link carries where to and when to be there by, and is read back as the same trip", () =>
  fc.assert(fc.property(destination, by, (to, by) => {
    // Directions' page has nothing of the trip yet, so however a fix names these, they're what a link must carry
    const page = { kind: "directions", to, ...by !== undefined && { by } } as unknown as Page
    expect(readBack(page)).toEqual(page)
  }))
)
