// The home's search as a person reads what it found: every row in the order drawn, places and the groups under them
// alike, the group each is in, and opening one as a tap does; and Photon answered by the test, as nothing here reaches
// it

import type { Page, Route } from "@playwright/test"
import { sheetOf } from "../support/camera.mts"
import { search } from "../support/app.mts"
import { routed } from "../support/contexts.mts"

/** The group of the places the map knows, which has no label of its own */
export const PLACES = "Places"

/** What search found, as drawn */
export const found = (page: Page) => {
  const panel = sheetOf(page)
  /** Every row in the order it's drawn: a place suggested, or a row of a labelled group */
  const rows = panel.getByRole("option").or(panel.getByRole("region").getByRole("listitem"))
  const first = rows.first()
  /** The label of the group a row is in: "Parking", "Events", "Further off", or PLACES for the places the map knows */
  const groupOf = (row = first) =>
    row.evaluate((element, PLACES) => element.closest("section[aria-label], ul[aria-label]")?.getAttribute("aria-label") ?? PLACES, PLACES)
  return {
    rows,
    first,
    groupOf,
    /** The places Photon found further off, under everything local */
    further: panel.getByRole("listbox", { name: "Further off" }).getByRole("option"),
    /** A labelled group's rows */
    group: (label: string | RegExp) => panel.getByRole("region", { name: label }).getByRole("listitem"),
    /** Opens a row as a tap does: a place by itself, any other by the button or link it is */
    open:  async (row = first) => {
      const control = row.getByRole("button").or(row.getByRole("link")).first()
      await (await control.count() ? control : row).click()
    },
    /** Whatever search says of itself aside: that nothing matched, or that it couldn't look something up */
    said:  panel.getByRole("status").or(panel.getByRole("alert")).or(panel.getByRole("note"))
  }
}

/** Types in the home's search, replacing what was typed */
export const type = (page: Page, query: string) =>
  search(page).field.fill(query)

/** A Photon feature, as it names a place: its name, its town, and where */
export const featureOf = (name: string, city: string, [lon, lat]: [number, number]) =>
  ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { name, city, osm_key: "building", osm_value: "yes" } })

/** Answers Photon's search, which must be asked, with the features given, or as the handler says */
export const routePhoton = (page: Page, answer: object[] | ((route: Route) => unknown)) =>
  routed(page, /^https:\/\/photon\.komoot\.io\/api\//, typeof answer === "function" ? answer : route => route.fulfill({ json: { type: "FeatureCollection", features: answer } }))
