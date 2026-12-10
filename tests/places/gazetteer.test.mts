import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { gazetteerOf, middleOf } from "../../scripts/map/gazetteer.mts"
import type { OsmElement } from "../../scripts/map/pbf.mts"
import { readFile } from "node:fs/promises"
import * as v from "valibot"
import { Gazetteer, type GazetteerPlace, buildingsAt, nameAt, placeAt } from "../../src/places/gazetteer.mts"
import { type Box, area as areaOf } from "../../src/geo/boxes.mts"
import { distance as metersBetween } from "../../src/geo/projection.mts"

const CENTER = { lat: 43.135, lon: -70.93 }

afterEach(() => vi.unstubAllGlobals())

/** A rectangle's corners, some degrees across, going round from one of them */
const rectangle = (west: number, south: number, east: number, north: number, from = 0) =>
  [[west, south], [east, south], [east, north], [west, north]]
    .map((_, i, corners) => corners[(i + from) % 4])
    .map(([lon, lat]) => ({ lat, lon }))

const bounds = (west: number, south: number, east: number, north: number): Box =>
  [west, south, east, north]

test("a rectangle's middle is its center, whichever corner its outline starts from", () =>
  fc.assert(fc.property(
    fc.double({ min: -1e-3, max: 1e-3, noNaN: true }),
    fc.double({ min: -1e-3, max: 1e-3, noNaN: true }),
    fc.double({ min: 1e-5, max: 1e-3, noNaN: true }),
    fc.double({ min: 1e-5, max: 1e-3, noNaN: true }),
    fc.nat(3),
    (x, y, width, height, from) => {
      const [west, south] = [CENTER.lon + x, CENTER.lat + y]
      const { lat, lon } = middleOf({ geometry: rectangle(west, south, west + width, south + height, from) })
      expect(lon).toBeCloseTo(west + width / 2, 9)
      expect(lat).toBeCloseTo(south + height / 2, 9)
    }
  ))
)

test("the gazetteer has named places and buildings, each building with its outline and the doors on it people walk through", () => {
  const [west, south, east, north] = [-70.931, 43.134, -70.929, 43.136]
  const outline = rectangle(west, south, east, north)
  const door = (id: number, { lat, lon }: { lat: number, lon: number }, entrance: string): OsmElement =>
    ({ type: "node", id, lat, lon, tags: { entrance } })
  const elements: OsmElement[] = [
    { type: "way", id: 1, nodes: [11, 12, 13, 14, 11], tags: { building: "university", name: "Kingsbury Hall", amenity: "library" }, geometry: [...outline, outline[0]], bounds: bounds(west, south, east, north) },
    door(11, outline[0], "main"),
    door(12, outline[1], "yes"),
    door(13, outline[2], "emergency"),
    // A door of some other building, which no named building has
    door(15, { lat: 43.2, lon: -70.9 }, "yes"),
    {
      type: "relation", id: 2, tags: { building: "yes", name: "Paul Creative Arts Center" }, bounds: bounds(-70.94, 43.13, -70.938, 43.132),
      members: [{ type: "way", ref: 3, role: "outer", geometry: [{ lat: 43.13, lon: -70.94 }, { lat: 43.132, lon: -70.938 }] }]
    },
    door(16, { lat: 43.132, lon: -70.938 }, "yes"),
    { type: "node", id: 20, ...CENTER, tags: { amenity: "cafe", name: "Zeke's" } },
    { type: "node", id: 21, ...CENTER, tags: { tourism: "artwork", name: "A Sculpture" } },
    { type: "node", id: 22, ...CENTER, tags: { amenity: "bench" } },
    { type: "way", id: 23, nodes: [], tags: { building: "yes" }, geometry: outline, bounds: bounds(west, south, east, north) }
  ]
  expect(gazetteerOf(elements)).toEqual([
    {
      name: "Kingsbury Hall",
      kind: "building",
      at: [-70.93, 43.135],
      extent: [west, south, east, north],
      outline: [[[west, south], [east, south], [east, north], [west, north]]],
      entrances: [[west, south], [east, south]]
    },
    {
      name: "Paul Creative Arts Center",
      kind: "building",
      at: [-70.939, 43.131],
      extent: [-70.94, 43.13, -70.938, 43.132],
      entrances: [[-70.938, 43.132]]
    },
    { name: "Zeke's", kind: "cafe", at: [CENTER.lon, CENTER.lat] }
  ])
})

const HALL: GazetteerPlace = { name: "Hall", kind: "building", at: [-70.93, 43.135], extent: [-70.931, 43.134, -70.929, 43.136] }
// A smaller building in a corner of the hall's extent, though not within its outline
const ANNEX: GazetteerPlace = { name: "Annex", kind: "building", at: [-70.9305, 43.1345], extent: [-70.931, 43.134, -70.93, 43.135] }
// A cafe some 40 m east of the hall, and a park around them all
const CAFE: GazetteerPlace = { name: "Cafe", kind: "cafe", at: [-70.9285, 43.1352] }
const PARK: GazetteerPlace = { name: "Park", kind: "park", at: [-70.93, 43.135], extent: [-70.94, 43.13, -70.92, 43.14] }
const PLACES = [PARK, CAFE, HALL, ANNEX]

/** Photon answering a reverse lookup with some features, and how often it was asked */
const photonAnswers = (features: object[]) => {
  const asked = vi.fn(async () => Response.json({ features }))
  vi.stubGlobal("fetch", asked)
  return asked
}

test("a spot in a building's courtyard, or in the corner its outline leaves out, isn't in it", () => {
  // A square building with a square courtyard, and an L next to it
  const ring = (west: number, south: number, east: number, north: number): [number, number][] =>
    [[west, south], [east, south], [east, north], [west, north]]
  const court: GazetteerPlace = { ...HALL, name: "Court", outline: [ring(-70.931, 43.134, -70.929, 43.136), ring(-70.9305, 43.1345, -70.9295, 43.1355)] }
  const ell: GazetteerPlace = {
    name: "L", kind: "building", at: [-70.92, 43.135], extent: [-70.921, 43.134, -70.919, 43.136],
    outline: [[[-70.921, 43.134], [-70.919, 43.134], [-70.919, 43.135], [-70.92, 43.135], [-70.92, 43.136], [-70.921, 43.136]]]
  }
  expect(buildingsAt([court, ell], { lat: 43.1352, lon: -70.9308 })).toEqual([court])
  expect(buildingsAt([court, ell], { lat: 43.135, lon: -70.93 })).toEqual([])
  expect(buildingsAt([court, ell], { lat: 43.1345, lon: -70.9195 })).toEqual([ell])
  expect(buildingsAt([court, ell], { lat: 43.1355, lon: -70.9195 })).toEqual([])
})

test("a spot is named for the smallest building it's in, unless the map's outline holds another's middle", () => {
  const spot = { lat: 43.1349, lon: -70.9301 }
  expect(placeAt(PLACES, spot)).toBe(ANNEX)
  // The hall drawn around the spot and its own middle, but not the annex's
  const hall = [[[-70.9303, 43.1347], [-70.929, 43.1347], [-70.929, 43.136], [-70.9303, 43.136], [-70.9303, 43.1347]]] as [number, number][][]
  expect(placeAt(PLACES, spot, hall)).toBe(HALL)
})

test("outside every building a spot is named for the nearest place within 60 m, and a park around it isn't one", () => {
  expect(placeAt(PLACES, { lat: 43.1352, lon: -70.928 })).toBe(CAFE)
  expect(placeAt(PLACES, { lat: 43.1352, lon: -70.92785 })).toBe(CAFE)
  expect(placeAt(PLACES, { lat: 43.1352, lon: -70.9277 })).toBeUndefined()
})

test("a spot is named by the map's label, then the gazetteer, then the map's address, and only then by Photon", async () => {
  const asked = photonAnswers([])
  const inHall = { lat: 43.1355, lon: -70.9295 }
  const nowhere = { lat: 43.2, lon: -70.8 }
  expect(await nameAt(PLACES, inHall, { label: "Label", address: "1 Main Street" })).toBe("Label")
  expect(await nameAt(PLACES, inHall, { address: "1 Main Street" })).toBe("Hall")
  expect(await nameAt(PLACES, nowhere, { address: "1 Main Street" })).toBe("1 Main Street")
  expect(asked).not.toHaveBeenCalled()
  expect(await nameAt(PLACES, nowhere)).toBeUndefined()
  expect(asked).toHaveBeenCalledOnce()
})

test("Photon names a spot beyond the gazetteer by the building it's in, else a place beside it, else its address", async () => {
  const nowhere = { lat: 43.2, lon: -70.8 }
  const feature = (coordinates: [number, number], properties: object) => ({ geometry: { coordinates }, properties })
  const house = feature([-70.8, 43.2], { osm_key: "building", osm_value: "house", housenumber: "12", street: "Main Street" })
  const barn = feature([-70.8, 43.2], { osm_key: "building", osm_value: "barn", name: "Barn", extent: [-70.801, 43.201, -70.799, 43.199] })
  const art = feature([-70.8, 43.2], { osm_key: "tourism", osm_value: "artwork", name: "Art" })
  const shop = feature([-70.8001, 43.2], { osm_key: "shop", osm_value: "bakery", name: "Bakery" })
  photonAnswers([art, house, shop, barn])
  expect(await nameAt([], nowhere)).toBe("Barn")
  photonAnswers([art, house, shop])
  expect(await nameAt([], nowhere)).toBe("Bakery")
  photonAnswers([art, house])
  expect(await nameAt([], nowhere)).toBe("12 Main Street")
  vi.stubGlobal("fetch", async () => { throw new TypeError("Load failed") })
  expect(await nameAt([], nowhere)).toBeUndefined()
})

//#region Naming a tap, for any spot (the build's own gazetteer)

const { places: BUILT } = v.parse(Gazetteer, JSON.parse(await readFile(new URL("../fixtures/data/src/map/gazetteer.json", import.meta.url), "utf8")))
const OUTLINED = BUILT.filter(place => place.kind === "building" && place.outline && place.extent)

/** How far across a box, or up it, in hundredths, evenly, as a double is seldom anywhere but its ends */
const aShare = fc.integer({ min: 0, max: 100 }).map(share => share / 100)

/** A spot within a box, by how far across and up it */
const spotIn = ([west, south, east, north]: Box, across: number, up: number) =>
  ({ lon: west + (east - west) * across, lat: south + (north - south) * up })

test("a spot in a building is named for a building that holds it, the smallest of them, and never for a place beside it", () =>
  fc.assert(fc.property(fc.constantFrom(...OUTLINED), aShare, aShare, (building, across, up) => {
    const spot = spotIn(building.extent!, across, up)
    const within = buildingsAt(BUILT, spot)
    fc.pre(within.length > 0)
    const named = placeAt(BUILT, spot)!
    expect(named).toBe(within[0])
    expect(named.kind).toBe("building")
    for (const other of within)
      expect(areaOf(named.extent!)).toBeLessThanOrEqual(areaOf(other.extent!))
  }))
)

test("a spot in a building the map outlines is named for the building whose middle that outline holds, whatever smaller one is in it", () =>
  fc.assert(fc.property(fc.constantFrom(...OUTLINED), aShare, aShare, (building, across, up) => {
    const spot = spotIn(building.extent!, across, up)
    const [lon, lat] = building.at
    fc.pre(buildingsAt([building], spot).length > 0 && buildingsAt([building], { lon, lat }).length > 0)
    const named = placeAt(BUILT, spot, building.outline)!
    expect(buildingsAt([{ ...building, at: named.at }], { lon: named.at[0], lat: named.at[1] })).toHaveLength(1)
    // The building itself, unless another's middle is in its outline too, as a wing's is
    if (BUILT.filter(other => other.kind === "building" && buildingsAt([building], { lon: other.at[0], lat: other.at[1] }).length > 0).length === 1)
      expect(named).toBe(building)
  }))
)

test("a spot is named for a place within 60 m or for nothing, and what the map labels there is its name before any place's", () =>
  fc.assert(fc.asyncProperty(fc.constantFrom(...BUILT), fc.double({ min: -0.002, max: 0.002, noNaN: true }), fc.double({ min: -0.002, max: 0.002, noNaN: true }), fc.string({ minLength: 1 }), async (place, east, north, label) => {
    const spot = { lon: place.at[0] + east, lat: place.at[1] + north }
    const named = placeAt(BUILT, spot)
    if (named && !buildingsAt(BUILT, spot).includes(named))
      expect(metersBetween(spot, { lon: named.at[0], lat: named.at[1] })).toBeLessThanOrEqual(60)
    expect(await nameAt(BUILT, spot, { label })).toBe(label)
    if (named)
      expect(await nameAt(BUILT, spot, { address: "1 Main Street" })).toBe(named.name)
  }))
)

//#endregion
