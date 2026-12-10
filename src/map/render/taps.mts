// What a tap on the map is of, what the base map shows there to name it by, and the pins a trip's ends are dragged by

import { watch, type Read, type Write } from "bruh/reactive"
import { Marker, type Map as MapLibre, type MapGeoJSONFeature } from "maplibre-gl"
import type { Place } from "../../places/search.mts"
import type { Page } from "../link.mts"
import { type GazetteerPlace, type MapHints, buildingsAt, nameAt, placeAt } from "../../places/gazetteer.mts"
import type { Building } from "../../places/buildings.mts"
import type { ParkingData } from "../../parking/sources.mts"
import { nearestOnLine, toLine } from "../../geo/lines.mts"
import { outlineHolds } from "../../geo/boxes.mts"
import { type Coordinates, distance } from "../../geo/projection.mts"
import { BASE } from "../basemap/style.mts"

const TAP_RADIUS = 22 // px, about a fingertip
// How near a mark a tap inside a building must be to be on the mark rather than the building: about the mark's own size
const MARK_RADIUS = 10 // px

// The start and end of a trip
const START = "#2f8f5b"
const END = "#c8423b"
// Further than this from a house, a street isn't the one it's on
const MAX_STREET = 80 // m

// How near a tap may be to an area's edge to be in it
const EDGE = 8 // px

// Further than this from a tap, a point of interest named there isn't the place by that name
const MAX_NAMED = 60 // m

/** A bus, a stop, a place the map knows by name, as its marker or outline, a parking area, or a spot it doesn't know */
export type Tap =
  | { kind: "bus",   id: string }
  | { kind: "stop",  stop: number }
  | { kind: "place", name: string }
  | { kind: "area",  id: string, place: Place }
  | { kind: "spot",  place: Place, hints: MapHints }

type Pixel = { x: number, y: number }

/** The rings of a polygon the map draws, as the gazetteer has outlines */
const ringsOf = (geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon) =>
  (geometry.type === "Polygon" ? geometry.coordinates : geometry.coordinates.flat()) as Coordinates[][]

/** The nearest feature of a layer within a fingertip of a point, or as near as given */
const nearestWithin = (map: MapLibre, point: Pixel, layer: string, reach = TAP_RADIUS) =>
  map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: [layer] })
    .map(feature => {
      const { x, y } = map.project((feature.geometry as GeoJSON.Point).coordinates as Coordinates)
      return { feature, distance: Math.hypot(x - point.x, y - point.y) }
    })
    .filter(({ distance }) => distance <= reach)
    .sort((a, b) => a.distance - b.distance)[0]?.feature

/** What the base map shows at a point, to name it */
const hintsAt = (map: MapLibre, point: Pixel): MapHints => {
  const layersOf = (sourceLayer: string) =>
    map.getStyle().layers
      .filter(layer => "source-layer" in layer && layer["source-layer"] === sourceLayer)
      .map(layer => layer.id)
  const named = (features: MapGeoJSONFeature[]) =>
    features.find(feature => feature.properties.name)?.properties.name as string | undefined
  const outline = map.queryRenderedFeatures([point.x, point.y], { layers: layersOf("building") })
    .map(feature => feature.geometry)
    .find((geometry): geometry is GeoJSON.Polygon | GeoJSON.MultiPolygon =>
      geometry.type === "Polygon" || geometry.type === "MultiPolygon"
    )
  const rings = outline && ringsOf(outline)

  return {
    label: named(map.queryRenderedFeatures([[point.x - 8, point.y - 8], [point.x + 8, point.y + 8]], { layers: layersOf("poi") })),
    outline: rings,
    address: rings && addressIn(map, rings)
  }
}

/**
 * The address of a building, from the house number the tiles have within its outline, and the street nearest that,
 * as the tiles don't say which street it's on
 */
const addressIn = (map: MapLibre, rings: Coordinates[][]) => {
  const house = map.querySourceFeatures(BASE, { sourceLayer: "housenumber" })
    .find(({ geometry }) => geometry.type === "Point" && outlineHolds(rings, { lon: geometry.coordinates[0], lat: geometry.coordinates[1] }))
  if (!house)
    return undefined
  const [lon, lat] = (house.geometry as GeoJSON.Point).coordinates
  const street = map.querySourceFeatures(BASE, { sourceLayer: "transportation_name" })
    .filter(({ properties }) => properties.name && properties.class !== "path")
    .flatMap(({ geometry, properties }) =>
      (geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [])
        .map(line => ({ name: properties.name as string, meters: nearestOnLine(toLine(line as Coordinates[]), { lat, lon }).meters }))
    )
    .filter(({ meters }) => meters <= MAX_STREET)
    .sort((a, b) => a.meters - b.meters)[0]
  return street && `${house.properties.housenumber} ${street.name}`
}

/**
 * A pin at each end of the trip, dropped elsewhere by dragging it, and named for where it's dropped. An end that's
 * you has your dot instead, as a pin would only catch up with you every so often. Each is named for its end and its
 * place, as the fields are, rather than MapLibre's "Map marker"
 */
export const dropPins = (map: MapLibre, state: { page: Read<Page | undefined>, from: Write<Place | undefined>, to: Write<Place | undefined>, gazetteer: Read<readonly GazetteerPlace[]> }) => {
  for (const [color, place, end] of [[START, state.from, "From"], [END, state.to, "To"]] as const) {
    const marker = new Marker({ color, draggable: true })
    marker.on("dragend", async () => {
      const { lng, lat } = marker.getLngLat()
      const dropped = { lon: lng, lat, name: "Dropped pin" }
      place.value = dropped
      const name = await nameAt(state.gazetteer.peek(), dropped, hintsAt(map, map.project([lng, lat])))
      if (name && place.peek() === dropped)
        place.value = { ...dropped, name }
    })
    // Only while directions are shown: the trip is kept for Back to return to, but its ends aren't marked elsewhere
    watch(() => {
      if (state.page.value?.kind === "directions" && place.value && !place.value.isYou) {
        marker.getElement().setAttribute("aria-label", `${end} ${place.value.name}`)
        marker.setLngLat([place.value.lon, place.value.lat]).addTo(map)
      }
      else
        marker.remove()
    })
  }
}

/** The polygons of a layer drawn within a few pixels of a point, its edge as much as inside it, as rings */
const polygonsAt = (map: MapLibre, point: Pixel, layer: string) =>
  map.getLayer(layer) ? map.queryRenderedFeatures([[point.x - EDGE, point.y - EDGE], [point.x + EDGE, point.y + EDGE]], { layers: [layer] })
    .map(feature => feature.geometry)
    .filter((geometry): geometry is GeoJSON.Polygon | GeoJSON.MultiPolygon => geometry.type === "Polygon" || geometry.type === "MultiPolygon")
    .map(ringsOf) : []

/** The name of the base map's point of interest drawn right at a point, its icon or its label, if it has one */
const pointOfInterestAt = (map: MapLibre, point: Pixel) =>
  map.queryRenderedFeatures([point.x, point.y], { layers: map.getStyle().layers.filter(layer => "source-layer" in layer && layer["source-layer"] === "poi").map(layer => layer.id) })
    .find(feature => feature.properties.name)?.properties.name as string | undefined

/**
 * Says what each tap is of: buses first, then stops, then the places with something on today, then laundry and
 * dining, then the fraternities' and sororities' houses, each by its mark within a fingertip, or tapped on itself
 * inside a building; then a place the gazetteer names whose icon or label is tapped, as a café is, then a building the
 * gazetteer outlines, then a parking area whose lot is tapped, else the spot itself
 */
export const listenForTaps = (map: MapLibre, state: { buildings: Read<readonly Building[]>, gazetteer: Read<readonly GazetteerPlace[]>, parking: Read<ParkingData> }, onTap: (tap: Tap) => void) => {
  map.on("mousemove", event => {
    const isTappable = ["vehicles", "stops", "events", "status", "buildings", "chapters"].some(layer => nearestWithin(map, event.point, layer))
    map.getCanvas().style.cursor = isTappable ? "pointer" : ""
  })

  map.on("click", event => {
    const { lng, lat } = event.lngLat
    const tapped = { lon: lng, lat }
    const gazetteer = state.gazetteer.peek()
    const nearest = <T,>(things: readonly T[], at: (thing: T) => Coordinates) =>
      things
        .map(thing => ({ thing, meters: distance(tapped, { lon: at(thing)[0], lat: at(thing)[1] }) }))
        .sort((a, b) => a.meters - b.meters)[0]
    // Inside a building, a mark beside the tap is the building's neighbor's, so only one tapped on itself is meant
    const isInBuilding = buildingsAt(gazetteer, tapped).length > 0
    const markAt = (layer: string) =>
      nearestWithin(map, event.point, layer, isInBuilding ? MARK_RADIUS : TAP_RADIUS)

    const bus = markAt("vehicles")
    if (bus)
      return onTap({ kind: "bus", id: bus.properties.id })

    const stop = markAt("stops")
    if (stop)
      return onTap({ kind: "stop", stop: stop.id as number })

    const marked = markAt("events")
    if (marked)
      return onTap({ kind: "place", name: marked.properties.place })

    // What a page's marks say of the halls or the laundry, while they stand in for the buildings' own (status.mts)
    const said = markAt("status")
    if (said)
      return onTap({ kind: "place", name: said.properties.name })

    const building = markAt("buildings")
    if (building && state.buildings.peek()[building.id as number])
      return onTap({ kind: "place", name: state.buildings.peek()[building.id as number].name })

    const house = markAt("chapters")
    if (house)
      return onTap({ kind: "place", name: house.properties.name })

    // A place the base map draws an icon or a label for, by the name the gazetteer has near it
    const labelled = pointOfInterestAt(map, event.point)
    const named = labelled === undefined ? undefined : nearest(gazetteer.filter(place => place.name === labelled), place => place.at)
    if (named && named.meters <= MAX_NAMED)
      return onTap({ kind: "place", name: named.thing.name })

    // A building the tap is inside, by the gazetteer's outlines, the one whose middle is in the outline the map draws
    // there first, as at any zoom the tiles' outlines may be simpler or joined
    const hints = hintsAt(map, event.point)
    if (isInBuilding)
      return onTap({ kind: "place", name: placeAt(gazetteer, tapped, hints.outline)!.name })

    // A parking area whose lot is tapped, or its edge, the one whose middle is nearest of those in it
    const lots = polygonsAt(map, event.point, "campus_parking")
    const area = nearest(state.parking.peek().areas.filter(({ at: [lon, lat] }) => lots.some(rings => outlineHolds(rings, { lon, lat }))), area => area.at)?.thing
    if (area)
      return onTap({ kind: "area", id: area.id, place: { lon: area.at[0], lat: area.at[1], name: area.name } })

    onTap({ kind: "spot", place: { lon: lng, lat, name: "Dropped pin" }, hints })
  })
}
