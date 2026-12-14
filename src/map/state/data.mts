// The map's bundled data, and what's derived from it: reactive values only, no DOM

import * as v from "valibot"
import { r } from "bruh/reactive"
import { type Feed, boardableStops, loadFeed, withIndexes } from "../../transit/feed.mts"
import { ModelFormat, emptyModel } from "../../transit/models/model.mts"
import { WalkData, loadGraph } from "../../routing/graph.mts"
import { createWalks } from "../../routing/walks.mts"
import { Places } from "../../places/buildings.mts"
import { Gazetteer } from "../../places/gazetteer.mts"
import { createPlaceSearch } from "../../places/search.mts"
import { CHAPTERS, aliasesOf, isPlaced } from "../../places/chapters.mts"
import { otherNames } from "../../social/aliases.mts"
import { CAMPUS, TOWNS } from "../../places/durham.mts"
import { type LoadedStyle, loadStyle } from "../basemap/style.mts"
import { TilesManifest } from "../basemap/tiles.mts"
import { EventsData } from "../../social/event.mts"
import { CoursesIndex, emptyIndex } from "../../courses/course.mts"
import { NO_PREREQS, PrereqsIndex } from "../../programs/prereqs.mts"
import { NO_PARKING, ParkingData } from "../../parking/sources.mts"
import { MenusIndex, NO_MENUS } from "../../dining/menus.mts"
import { NO_ROOMS, RoomsData } from "../../courses/bookings.mts"
import { NO_PROFILES, Profiles, searchNamesOf } from "../../places/profiles.mts"
import { latest } from "../../shell/build.mts"

/** The chapters' houses by their letters and nicknames, which places go by besides what people call them (aliases.mts) */
const NICKNAMES = CHAPTERS.filter(isPlaced).flatMap(chapter => aliasesOf(chapter).map(alias => [alias, chapter.name] as const))

/** What a timetable that can't load is, as no buses at all */
const NO_FEED = (): Feed => withIndexes({ version: "", start: "", end: "", routes: [], stops: [], services: {}, trips: [], shapes: {} })

/**
 * The bundled data, loaded, each swapped for a newer build's as it comes, which everything derived from it follows.
 * The map starts with whatever loads in time, and with nothing of any file that fails or is late (build.mts's
 * `missing`, which the sheet names), so a file that can't load holds back nothing else, and the map takes it in once
 * it does: no buses, no walking network (walks then go straight), no places, no tiles of ours, and no base map, which
 * the map waits for before it draws at all
 */
export const loadMapData = async () => {
  const [feed, gazetteerData, tiles, style, places, events, rooms, coursesIndex, prereqsIndex, parking, menus, profiles] = await Promise.all([
    latest("gtfs", loadFeed, NO_FEED),
    // None of OpenStreetMap's places, but notunh's own it adds to them
    latest("gazetteer", Gazetteer, () => v.parse(Gazetteer, { made: { extract: "", generator: "" }, places: [] })),
    latest("tiles", TilesManifest, (): TilesManifest => ({})),
    latest("style", loadStyle, (): LoadedStyle | undefined => undefined),
    latest("places", Places, (): Places => ({ inputs: "", buildings: [] })),
    // Today's events, none if they can't load
    latest("events", EventsData, (): EventsData => ({ fetched: 0, events: [], orgs: [], games: [] })),
    // The rooms to book and the week's bookings as of the build, which the Worker's newer word is merged over (rooms.mts)
    latest("rooms", RoomsData, () => NO_ROOMS),
    // The indexes alone, which name the term files and the prerequisites loaded once something asks (state/courses.mts),
    // and the parking areas, which are as small
    latest("courses", CoursesIndex, emptyIndex),
    latest("prereqs", PrereqsIndex, () => NO_PREREQS),
    latest("parking", ParkingData, () => NO_PARKING),
    // The dining halls' hours, for their places' pages
    latest("menus", MenusIndex, NO_MENUS),
    // Buildings' profiles, for their places' pages and search
    latest("profiles", Profiles, () => NO_PROFILES)
  ])
  // The walking network and the model are the two largest files, and the map is usable without them, on straight
  // walks and the timetable's own times, so they're marked to load after the rest (map/index.html.tsx) and aren't
  // waited for. What's written from them waits (build.mts's `settled`)
  const [model, network] = await Promise.all([
    latest("model", ModelFormat, emptyModel),
    latest("walk", WalkData, (): WalkData | undefined => undefined)
  ])
  const graph = r(() => network.value && loadGraph(network.value))
  const gazetteer = r(() => gazetteerData.value.places)
  const buildings = r(() => places.value.buildings)
  const walks = r(() => createWalks(feed.value.stops, graph.value, gazetteer.value))

  /**
   * Places by name and by what people call them, profiled buildings by their other names too, laundry and dining
   * first, then the stops buses pick up at, then the rest of Durham
   */
  const searchPlaces = r(() => {
    const boardable = boardableStops(feed.value)
    const all = [
      ...buildings.value.map(({ lat, lon, name }) => ({ lat, lon, name })),
      ...feed.value.stops.filter((_, i) => boardable.has(i)).map(({ lat, lon, name }) => ({ lat, lon, name })),
      ...gazetteer.value.map(({ name, at: [lon, lat] }) => ({ lat, lon, name })),
      ...TOWNS
    ]
    return createPlaceSearch(all, CAMPUS, otherNames(all.map(({ name }) => name), [...NICKNAMES, ...searchNamesOf(profiles.value)]))
  })
  return { feed, model, tiles, style, gazetteer, buildings, walks, searchPlaces, events, rooms, coursesIndex, prereqsIndex, parking, menus, profiles }
}

export type MapData = Awaited<ReturnType<typeof loadMapData>>

/**
 * What each file the map loads is, as the sheet says it couldn't load. UNH's events aren't said there: the home and
 * the week say so above the lists that would otherwise read as a quiet day (Week.tsx's `EventsFailing`), once
 */
export const DATA_WORDS: Record<string, string> = {
  gtfs:      "the bus timetable",
  model:     "the buses' learned times",
  walk:      "the walking paths",
  gazetteer: "Durham's places",
  tiles:     "the campus map",
  style:     "the map",
  places:    "the laundry and dining halls",
  rooms:     "the rooms to book",
  courses:   "the courses",
  prereqs:   "the prerequisites",
  parking:   "parking",
  menus:     "the dining halls' hours",
  profiles:  "the buildings' profiles"
}
