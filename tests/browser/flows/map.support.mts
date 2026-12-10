// The map's pages as a person moves among them: where the sheet is scrolled to, where the keyboard's focus is, a
// building's photos, and the build's places picked by what they are: buildings with photos, and a place inside a
// building

import type { Page } from "@playwright/test"
import { type GazetteerPlace, Gazetteer, buildingsAt } from "../../../src/places/gazetteer.mts"
import type { Profiles } from "../../../src/places/profiles.mts"
import { urlOf } from "../../../src/map/link.mts"
import { ROOMS, pathOf } from "../../../src/laundry/rooms.mts"
import * as v from "valibot"
import { sheetOf } from "../support/camera.mts"
import { named } from "../support/data.mts"

/** The build's places, as the map has them */
export const places: readonly GazetteerPlace[] = v.parse(Gazetteer, named("gazetteer") ?? { places: [] }).places

const profiles = named<Profiles>("profiles")?.profiles ?? {}

/** The buildings with photos, each with its page and its photos' captions, those with the most photos first */
export const pictured = Object.entries(profiles)
  .filter(([name, profile]) => profile.photos.length > 0 && places.some(place => place.name === name))
  .map(([name, profile]) => ({ name, path: urlOf({ kind: "place", name }), captions: profile.photos.map(({ caption }) => caption) }))
  .sort((a, b) => b.captions.length - a.captions.length || a.name.localeCompare(b.name))

/** A shop, a café, or an office inside a building's outline, with the building: the first by name, or none */
export const inside = places
  .filter(place => place.kind !== "building" && !place.extent)
  .flatMap(place => {
    const [building] = buildingsAt(places, { lon: place.at[0], lat: place.at[1] }).filter(building => building.outline && building.name !== place.name)
    return building && places.filter(other => other.name === place.name).length === 1 ? [{ place, building }] : []
  })
  .sort((a, b) => a.place.name.localeCompare(b.place.name))[0]

/** A place that's no building, with a name no other place has, as a café is: the first by name */
export const shop = places
  .filter(place => ["cafe", "restaurant", "fast_food"].includes(place.kind) && places.filter(other => other.name === place.name).length === 1)
  .sort((a, b) => a.name.localeCompare(b.name))[0]

/** How far down the sheet's page is scrolled, by the part of the sheet that scrolls, after scrolling it to `to` where that's given */
export const scrolled = (page: Page, to?: number) =>
  sheetOf(page).evaluate((panel, to) => {
    const body = [panel, ...panel.querySelectorAll("*")].find(element => element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY))
    if (body && to !== undefined)
      body.scrollTop = to
    return body?.scrollTop ?? 0
  }, to)

/** Where the keyboard's focus is: in the page the sheet shows and in sight, on the page's body, or elsewhere */
export const focusOf = (page: Page) =>
  sheetOf(page).evaluate(panel => {
    const active = document.activeElement
    if (!active || active === document.body)
      return "body"
    return panel.contains(active) && active.getClientRects().length > 0 ? "sheet" : "elsewhere"
  })

/** A building's photos on its page: the strip's buttons, and the viewer over everything */
export const photos = (page: Page) => {
  const panel = sheetOf(page)
  const viewer = page.getByRole("dialog", { name: /^Photos of / })
  return {
    strip:  panel.getByRole("list", { name: "Photos" }).getByRole("button"),
    viewer,
    close:  viewer.getByRole("button", { name: "Close" }),
    /** How far along the viewer is scrolled, in slides */
    slide:  () => viewer.getByRole("list").evaluate(list => list.scrollLeft / list.clientWidth)
  }
}

/** A photo's bytes, one clear pixel, for a route to answer /api/photo with */
export const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")

/**
 * A laundry hall as the app links it: the room of the laundry's own list that the building's name names, at the path
 * the map's lines give it (src/laundry/rooms.mts), as the building is "Christensen Hall" and its room "Christensen",
 * and Stoke Hall's rooms "Stoke Hall G05" and "Stoke Hall G72"; or none where no room is the building's
 */
export const laundryRoom = (building: string) => {
  const room = ROOMS.find(({ name }) => name === building) ?? ROOMS.find(({ name }) => building.startsWith(`${name} `) || name.startsWith(`${building} `))
  return room && { name: room.name, path: pathOf(room.id) }
}
