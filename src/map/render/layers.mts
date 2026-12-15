// The map's own sources and layers, drawn over the base map, and what fills them as the data changes: the routes in
// lanes side by side where they share a street, the stops, the laundry and dining buildings, the fraternities' and
// sororities' houses, today's events, and which routes and buses stand out

import { r, watch, type Read } from "bruh/reactive"
import { resource } from "bruh/time"
import CorridorWorker from "./corridors.worker.mts?worker"
import type { GeoJSONSource, Map as MapLibre } from "maplibre-gl"
import type { Feed } from "../../transit/feed.mts"
import type { Itinerary } from "../../routing/plan.mts"
import type { Building } from "../../places/buildings.mts"
import type { GazetteerPlace } from "../../places/gazetteer.mts"
import { chapterNamed } from "../../places/chapters.mts"
import type { Placed } from "../state/today.mts"
import { clockOf } from "../../shared/time.mts"
import { groupBy } from "../../shared/group.mts"
import { isPractice } from "../../social/sport.mts"
import { type Saves, NO_SAVES, isYours } from "../../social/saves.mts"
import type { Coordinates } from "../../geo/projection.mts"
import { type Corridors, type Strand, laneSlots, lanePieces, measureCorridors } from "./corridors.mts"
import { DENSITY, GREEK, QUIET, buildingIcon, busIcon, chapterIcon, chevronIcon } from "./icons.mts"

const FONT = ["Noto Sans Bold"]
// The page's ink, the accent today's events are drawn in, and the gold of one that's yours
const INK = "#23262e"
const EVENT = "#2f4f9e"
const STAR = "#c98a00"

export const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features
})

export const line = (coordinates: Coordinates[], properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
  type: "Feature",
  properties,
  geometry: { type: "LineString", coordinates }
})

const ZOOMS = [12, 13.5, 15, 17]

/** Pixels across at each zoom, from low at zoom 12 to high at 17 */
const widthAt = (low: number, high: number) => (zoom: number) =>
  low + (high - low) * (zoom - 12) / 5

const byZoom = (f: (zoom: number) => any) =>
  ["interpolate", ["linear"], ["zoom"], ...ZOOMS.flatMap(zoom => [zoom, f(zoom)])] as any

const lineWidth = (low: number, high: number) =>
  byZoom(widthAt(low, high))

// Route lanes sit side by side, each a line width over
const LANE = widthAt(1.75, 4.5)
const CASING = widthAt(3.5, 7)
// Each piece of a lane is pushed over on screen by its slot, so lanes stay a line width apart at any zoom
const laneOffset = byZoom(zoom => ["*", ["get", "slot"], LANE(zoom)])

// Chevrons are scaled so a lane is this many of their icon pixels across. Their offset in icon pixels is then a fixed
// multiple of the slot
const CHEVRON_LANE = 3
const CHEVRON_SIZE = (zoom: number) => LANE(zoom) / CHEVRON_LANE

/** A color most of the way to white, faded without the overlapping ends of a lane's pieces showing through */
const fade = (color: string) =>
  "#" + [1, 3, 5].map(i => Math.round(255 - (255 - parseInt(color.slice(i, i + 2), 16)) * 0.15).toString(16).padStart(2, "0")).join("")

/** Chevrons along a line layer, showing which way its buses go */
const arrows = (id: string, source: string, filter?: any) => ({
  id,
  type: "symbol" as const,
  source,
  minzoom: 13.5,
  ...filter ? { filter } : {},
  layout: {
    "symbol-placement": "line" as const,
    "symbol-spacing": 120,
    "icon-image": ["concat", "chevron-", ["get", "route"]] as any,
    "icon-size": byZoom(CHEVRON_SIZE),
    // Icon pixels down are to the right of the line, where its lane is drawn
    "icon-offset": ["coalesce", ["get", "offset"], ["literal", [0, 0]]] as any,
    "icon-padding": 6,
    "icon-ignore-placement": true,
    "icon-rotation-alignment": "map" as const,
    "icon-keep-upright": false
  }
})

/** Each stop as a feature, by its index, which taps give back */
const stopFeatures = (feed: Feed) =>
  feed.stops.map((stop, i): GeoJSON.Feature => ({
    type: "Feature",
    id: i,
    properties: { name: stop.name },
    geometry: { type: "Point", coordinates: [stop.lon, stop.lat] }
  }))

/** Each route's shapes, for laying out the lanes routes share */
const strandsOf = (feed: Feed): Strand[] =>
  feed.routes.flatMap(route =>
    [...new Set(feed.trips.filter(trip => trip.route === route.id).map(trip => trip.shape))]
      .map(shape => ({ route: route.id, coordinates: feed.shapes[shape] }))
  )

/** ms the worker has to lay the corridors out, about ten times what a slow phone takes, before it's taken for stuck */
const CORRIDORS_PATIENCE_MS = 5_000

/**
 * A timetable's corridors, measured in a worker, as that's a few hundred ms of a slow phone's main thread (LOAD-08);
 * measured here instead where the worker can't start, fails, or hasn't answered in CORRIDORS_PATIENCE_MS
 */
const corridorsOf = async (feed: Feed, signal: AbortSignal): Promise<Corridors> => {
  const strands = strandsOf(feed)
  if (!strands.length)
    return []
  let worker: Worker | undefined
  try {
    signal.throwIfAborted()
    const asked = worker = new CorridorWorker()
    return await new Promise<Corridors>((resolve, reject) => {
      const given = AbortSignal.any([signal, AbortSignal.timeout(CORRIDORS_PATIENCE_MS)])
      given.addEventListener("abort", () => reject(given.reason), { once: true })
      asked.onmessage = ({ data }: MessageEvent<Corridors>) => resolve(data)
      asked.onerror = asked.onmessageerror = reject
      asked.postMessage(strands)
    })
  }
  catch (error) {
    if (signal.aborted)
      throw error
    return measureCorridors(strands)
  }
  finally {
    worker?.terminate()
  }
}

/** Each laundry and dining building as a feature, by its index, which taps give back */
const buildingFeatures = (buildings: readonly Building[]) =>
  buildings.map(({ kind, name, lat, lon }, i): GeoJSON.Feature => ({
    type: "Feature",
    id: i,
    properties: { kind, name, color: QUIET[kind] },
    geometry: { type: "Point", coordinates: [lon, lat] }
  }))

/** Each fraternity's and sorority's house the gazetteer places as a feature, by its name, which taps give back */
export const chapterFeatures = (places: readonly GazetteerPlace[]) =>
  places.flatMap(({ name, at }): GeoJSON.Feature[] => {
    const chapter = chapterNamed(name)
    return chapter ? [{
      type: "Feature",
      properties: { name, kind: chapter.kind, letters: chapter.letters, color: GREEK[chapter.kind] },
      geometry: { type: "Point", coordinates: at }
    }] : []
  })

/**
 * A marker for each place with something on today, which a tap opens, labelled in words by what's on there now,
 * "Tennis · till 3:00 PM", filled, else by what's next, "Soccer · 3:00 PM", outlined. Today's list is soonest first,
 * so the first at a place still to end is the one it's labelled by, but for practices, which only label a place
 * that has nothing else on, drawn muted (src/social/sport.mts), and anything yours (saved, an activity you follow, or
 * one you're going to), which labels its place first, in gold, from further out
 */
export const eventFeatures = (placed: readonly Placed[], now: number, saves: Saves = NO_SAVES) =>
  [...groupBy(placed.filter(({ event }) => event.end > now), ({ place }) => place.name).values()].map((here, i): GeoJSON.Feature => {
    const mine = here.find(({ event }) => isYours(saves, event))
    const { event, place } = mine ?? here.find(({ event }) => !isPractice(event)) ?? here[0]
    return {
      type: "Feature",
      id: i,
      properties: {
        place: place.name,
        on:    event.start <= now,
        yours: Boolean(mine),
        muted: isPractice(event) && !mine,
        label: event.start <= now ? `${event.title} · till ${clockOf(event.end)}` : `${event.title} · ${clockOf(event.start)}`
      },
      geometry: { type: "Point", coordinates: [place.lon, place.lat] }
    }
  })

/** Adds the map's own images, sources, and layers, all empty until drawn */
export const addLayers = (map: MapLibre) => {
  for (const kind of ["laundry", "dining"] as const)
    map.addImage(`building-${kind}`, buildingIcon(kind), { pixelRatio: DENSITY })
  for (const kind of ["fraternity", "sorority"] as const)
    map.addImage(`chapter-${kind}`, chapterIcon(kind), { pixelRatio: DENSITY })

  map.addSource("buildings", { type: "geojson", data: collection([]) })
  map.addSource("chapters",  { type: "geojson", data: collection([]) })
  map.addSource("events",    { type: "geojson", data: collection([]) })
  map.addSource("routes",    { type: "geojson", data: collection([]) })
  map.addSource("stops",     { type: "geojson", data: collection([]) })
  map.addSource("itinerary", { type: "geojson", data: collection([]) })
  map.addSource("vehicles",  { type: "geojson", data: collection([]) })

  const rounded = { "line-join": "round", "line-cap": "round" } as const
  const isRide = ["==", ["get", "kind"], "ride"] as any

  // Beneath everything of ours, faded in once the campus is close enough to tell buildings apart, and named
  // closer still, where there's room
  map.addLayer({
    id: "buildings",
    type: "symbol",
    source: "buildings",
    minzoom: 13.5,
    layout: {
      "icon-image": ["concat", "building-", ["get", "kind"]],
      "icon-size": ["interpolate", ["linear"], ["zoom"], 13.5, 0.8, 17, 1],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "text-field": ["step", ["zoom"], "", 16.5, ["get", "name"]],
      "text-font": FONT,
      "text-size": 10,
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-max-width": 8,
      "text-optional": true
    },
    paint: {
      "icon-opacity": ["interpolate", ["linear"], ["zoom"], 13.5, 0, 14.5, 0.85],
      "text-color": ["get", "color"],
      "text-halo-color": "white",
      "text-halo-width": 1.25
    }
  })

  // The fraternities' and sororities' houses, as quiet as the buildings and faded in with them, labelled by their
  // letters once the houses are far enough apart to read. They take their place from the base map's labels, so a
  // house is named once, by its letters, rather than again by whatever OpenStreetMap calls it
  map.addLayer({
    id: "chapters",
    type: "symbol",
    source: "chapters",
    minzoom: 14,
    layout: {
      "icon-image": ["concat", "chapter-", ["get", "kind"]],
      "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.75, 17, 1],
      "icon-allow-overlap": true,
      "text-field": ["step", ["zoom"], "", 15.5, ["get", "letters"]],
      "text-font": FONT,
      "text-size": ["interpolate", ["linear"], ["zoom"], 15.5, 10, 18, 12],
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-optional": true
    },
    paint: {
      "icon-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0, 15, 0.9],
      "text-color": ["get", "color"],
      "text-halo-color": "white",
      "text-halo-width": 1.25
    }
  })

  // The places with something on today, filled while it's on and outlined till then, labelled once the campus is close
  map.addLayer({
    id: "events",
    type: "circle",
    source: "events",
    minzoom: 13,
    paint: {
      // A place with only practices on is smaller and fainter, there to say something's on but not to go to
      // One that's yours is larger, in gold
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, ["case", ["get", "yours"], 6, ["get", "muted"], 3, 4], 17, ["case", ["get", "yours"], 12, ["get", "muted"], 6.5, 9]],
      "circle-color": ["case", ["get", "on"], ["case", ["get", "yours"], STAR, EVENT], "white"],
      "circle-stroke-color": ["case", ["get", "on"], "white", ["get", "yours"], STAR, EVENT],
      "circle-stroke-width": ["case", ["get", "yours"], 3, ["get", "muted"], 1.5, 2],
      "circle-opacity": ["case", ["get", "muted"], 0.75, 1],
      "circle-stroke-opacity": ["case", ["get", "muted"], 0.75, 1]
    }
  })
  // Labelled once the campus is close, but what's yours, which is labelled from further out, larger and in gold
  for (const yours of [false, true])
    map.addLayer({
      id: yours ? "yours-labels" : "event-labels",
      type: "symbol",
      source: "events",
      minzoom: yours ? 13.5 : 15.5,
      filter: yours ? ["get", "yours"] : ["!", ["get", "yours"]],
      layout: {
        "text-field": ["get", "label"],
        "text-font": FONT,
        "text-size": yours ? 12 : ["case", ["get", "muted"], 10, 11],
        "text-offset": [0, yours ? 1.2 : 1],
        "text-anchor": "top",
        "text-max-width": 9,
        "text-optional": !yours
      },
      paint: {
        "text-color": yours ? STAR : EVENT,
        "text-halo-color": "white",
        "text-halo-width": 1.5,
        "text-opacity": yours ? 1 : ["case", ["get", "muted"], 0.6, 1]
      }
    })

  map.addLayer({
    id: "routes-casing",
    type: "line",
    source: "routes",
    layout: rounded,
    paint: { "line-color": "white", "line-width": byZoom(CASING), "line-offset": laneOffset }
  })
  map.addLayer({
    id: "routes",
    type: "line",
    source: "routes",
    layout: rounded,
    paint: { "line-color": ["get", "color"], "line-width": byZoom(LANE), "line-offset": laneOffset }
  })
  // Slide steps get no chevrons. They're too short to fit any, except overzoomed, where they'd crowd
  map.addLayer(arrows("routes-arrows", "routes", ["!", ["get", "isSliding"]]))

  map.addLayer({
    id: "itinerary-casing",
    type: "line",
    source: "itinerary",
    filter: isRide,
    layout: rounded,
    paint: { "line-color": "white", "line-width": lineWidth(6, 14) }
  })
  map.addLayer({
    id: "itinerary-ride",
    type: "line",
    source: "itinerary",
    filter: isRide,
    layout: rounded,
    paint: { "line-color": ["get", "color"], "line-width": lineWidth(4, 10) }
  })
  map.addLayer(arrows("itinerary-arrows", "itinerary", isRide))
  // A walk along the streets is dotted; one only estimated as a straight line, where the network doesn't join its
  // ends, is dashed and faint, as the guess it is
  map.addLayer({
    id: "itinerary-walk",
    type: "line",
    source: "itinerary",
    filter: ["==", ["get", "kind"], "walk"],
    layout: rounded,
    paint: {
      "line-color": INK,
      "line-width": lineWidth(2.5, 5),
      "line-dasharray": ["case", ["get", "isEstimate"], ["literal", [1.5, 1.5]], ["literal", [0.1, 2]]],
      "line-opacity": ["case", ["get", "isEstimate"], 0.5, 1]
    }
  })

  map.addLayer({
    id: "stops",
    type: "circle",
    source: "stops",
    minzoom: 12.5,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12.5, 2.5, 17, 6],
      "circle-color": "white",
      "circle-stroke-color": INK,
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 12.5, 1, 17, 2]
    }
  })
  map.addLayer({
    id: "stop-labels",
    type: "symbol",
    source: "stops",
    minzoom: 16,
    layout: {
      "text-field": ["get", "name"],
      "text-font": FONT,
      "text-size": 11,
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-max-width": 9,
      "text-optional": true
    },
    paint: {
      "text-color": INK,
      "text-halo-color": "white",
      "text-halo-width": 1.5
    }
  })

  map.addLayer({
    id: "vehicles",
    type: "symbol",
    source: "vehicles",
    layout: {
      "icon-image": ["concat", "bus-", ["get", "route"]],
      "icon-rotate": ["get", "bearing"],
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
      "icon-size": ["interpolate", ["linear"], ["zoom"], 11, ["*", 0.6, ["get", "scale"]], 16, ["*", 1, ["get", "scale"]]],
      "text-field": ["get", "label"],
      "text-font": FONT,
      "text-size": ["interpolate", ["linear"], ["zoom"], 11, 7, 16, 11],
      "text-offset": [0, 0.15],
      "text-allow-overlap": true
    },
    paint: {
      "text-color": ["get", "text"],
      "icon-opacity": ["get", "opacity"],
      "text-opacity": ["get", "opacity"]
    }
  })
}

/** Draws the routes, stops, buildings, chapters' houses, and today's events as the data has them, and which stand out */
export const drawLayers = (
  map: MapLibre,
  state: {
    feed:             Read<Feed>,
    buildings:        Read<readonly Building[]>,
    gazetteer:        Read<readonly GazetteerPlace[]>,
    todayPlaced:      Read<readonly Placed[]>,
    saves:            Read<Saves>,
    now:              Read<number>,
    shownRoutes:      Read<ReadonlySet<string>>,
    highlightedRoute: Read<string | undefined>,
    drawnItinerary:   Read<Itinerary | undefined>
  },
  styled: Read<boolean>
) => {
  // Each source set as the data has it while the map has its style, and again once a style it loads afresh is in, as
  // after its WebGL is given back or a newer build's style that can't be diffed, which have none of these until then
  const whileStyled = (draw: () => void) =>
    watch(() => {
      if (styled.value)
        draw()
    })
  whileStyled(() => {
    map.getSource<GeoJSONSource>("buildings")!.setData(collection(buildingFeatures(state.buildings.value)))
  })
  whileStyled(() => {
    map.getSource<GeoJSONSource>("chapters")!.setData(collection(chapterFeatures(state.gazetteer.value)))
  })
  // Again each minute, as what's on at a place changes
  const minute = r(() => Math.floor(state.now.value / 60))
  watch([styled, state.todayPlaced, minute, state.saves], () => {
    if (styled.value)
      map.getSource<GeoJSONSource>("events")!.setData(collection(eventFeatures(state.todayPlaced.value, minute.value * 60_000, state.saves.value)))
  })

  // Each route's bus and chevrons in its color, and the stops, as the timetable has them
  whileStyled(() => {
    for (const route of state.feed.value.routes)
      for (const [image, draw] of [[`bus-${route.id}`, busIcon], [`chevron-${route.id}`, chevronIcon]] as const)
        if (map.hasImage(image))
          map.updateImage(image, draw(route.color))
        else
          map.addImage(image, draw(route.color), { pixelRatio: DENSITY })
    map.getSource<GeoJSONSource>("stops")!.setData(collection(stopFeatures(state.feed.value)))
  })

  // Only the routes shown share lanes, so they're laid out again when that changes. The corridors are of the timetable
  // they were measured for, and stay drawn while a newer timetable's are measured, so the routes are never blank
  const corridors = resource(state.feed, async (feed, signal) => ({ feed, corridors: await corridorsOf(feed, signal) }))
  whileStyled(() => {
    const measured = corridors.last.value?.value
    if (!measured)
      return
    const { routes } = measured.feed
    const colors = new Map(routes.map(route => [route.id, route.color]))
    const lanes = laneSlots(measured.corridors, state.shownRoutes.value, routes.map(route => route.id))
    map.getSource<GeoJSONSource>("routes")!.setData(collection(
      lanePieces(lanes).map(({ route, slot, isSliding, coordinates }) => {
        const color = colors.get(route)!
        return line(coordinates, { route, slot, isSliding, color, faded: fade(color), offset: [0, slot * CHEVRON_LANE] })
      })
    ))
  })
  whileStyled(() => {
    map.setFilter("vehicles", ["in", ["get", "route"], ["literal", [...state.shownRoutes.value]]])
  })

  // Routes fade behind the itinerary drawn, and a highlighted one stands out: on top, wider, the rest faded
  whileStyled(() => {
    const highlighted = state.highlightedRoute.value
    const isHighlighted = ["==", ["get", "route"], highlighted ?? ""] as any
    const dim = (bright: any, dimmed: any) =>
      state.drawnItinerary.value ? dimmed :
      highlighted                ? ["case", isHighlighted, bright, dimmed] as any :
                                   bright
    const opacity = (dimmed: number) => dim(1, dimmed)
    const wider = (width: (zoom: number) => number) =>
      byZoom(zoom => ["case", isHighlighted, width(zoom) * 1.6, width(zoom)])
    // Faded by color rather than opacity, as a lane's pieces overlap where they meet
    map.setPaintProperty("routes", "line-color", dim(["get", "color"], ["get", "faded"]))
    map.setPaintProperty("routes-arrows", "icon-opacity", opacity(0.15))
    map.setPaintProperty("routes-casing", "line-opacity", opacity(0.3))
    map.setPaintProperty("routes", "line-width", wider(LANE))
    map.setPaintProperty("routes-casing", "line-width", wider(CASING))
    for (const layer of ["routes-casing", "routes"])
      map.setLayoutProperty(layer, "line-sort-key", ["case", isHighlighted, 1, 0])
  })
}
