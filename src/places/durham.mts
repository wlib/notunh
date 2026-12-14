// Durham, the town campus is in: the middle of campus, which search and a name on two places prefer the nearer to;
// how far from it a place is still in town; and the town's postal address, which structured data gives its places

import { type Point, distance } from "../geo/projection.mts"
import type { Place } from "./search.mts"

/** The middle of campus */
export const CAMPUS: Point = { lat: 43.1365, lon: -70.9345 }

/** How far from the middle of campus a place is still in Durham */
const TOWN_METERS = 5000

export const isInDurham = (at: Point) =>
  distance(at, CAMPUS) <= TOWN_METERS

/**
 * The towns the buses go to, each at where a trip there ends: Dover's Transportation Center, Newmarket's Town Hall,
 * and Portsmouth's Market Square. The map's own places are Durham's, so these are found by search and have a page
 * (MAP-13) by being listed here
 */
export const TOWNS: readonly Place[] = [
  { name: "Dover", lat: 43.19804, lon: -70.87813 },
  { name: "Newmarket", lat: 43.07735, lon: -70.93983 },
  { name: "Portsmouth", lat: 43.07702, lon: -70.75784 }
]

/** A town by its name, in any case */
export const townOf = (name: string | undefined) =>
  TOWNS.find(town => town.name.toLowerCase() === name?.trim().toLowerCase())

/** Where Durham's places are, by the town's own post office, as a postal address says it */
export const ADDRESS = { addressLocality: "Durham", addressRegion: "NH", postalCode: "03824", addressCountry: "US" }
