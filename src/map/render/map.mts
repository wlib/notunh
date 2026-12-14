import "maplibre-gl/dist/maplibre-gl.css"
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import { Map as MapLibre, AttributionControl, GPUInitializationError, Marker, NavigationControl, addProtocol, setWorkerUrl } from "maplibre-gl"
import { type Read, r, watch } from "bruh/reactive"
import type { ErrorEvent, StyleSpecification, Tile } from "maplibre-gl"
import type { Coordinates } from "../../geo/projection.mts"
import type { MapState } from "../state/map.mts"
import { DRAWN_ICONS, glyphsFrom, hostedAt, spriteFrom, upstreamGlyphs } from "../basemap/style.mts"
import { PROTOCOL, tileLoader } from "../basemap/tiles.mts"
import { type Aim, type Padding, type Show, aimed, framing } from "./camera.mts"
import { covering } from "../ui/sheet.mts"
import { wayKey } from "../../routing/plan.mts"
import { gazetteerPlaceOf } from "../../social/event.mts"
import type { Box } from "../../geo/boxes.mts"
import { viewOf } from "../link.mts"
import type { Place } from "../../places/search.mts"
import { DENSITY, poiIcon } from "./icons.mts"
import { addLayers, drawLayers } from "./layers.mts"
import { drawItinerary } from "./itinerary.mts"
import { type Tap, dropPins, listenForTaps } from "./taps.mts"
import { animateBuses } from "./buses.mts"
import { showYou } from "./you.mts"
import { showStatus } from "./status.mts"
import { CAMPUS } from "../../places/durham.mts"

/**
 * Whether the map has its style to change: not while its WebGL is lost, as MapLibre drops the style then and only
 * loads it again, as it was, once the context is back, nor while a style is loaded afresh, as a newer build's that
 * can't be diffed is, whose sources aren't there until it's in. What reads it and changes the style is done again then
 */
const styledOf = (map: MapLibre): Read<boolean> => {
  const styled = r(true)
  map.on("webglcontextlost", () => styled.value = false)
  map.on("styledataloading", () => styled.value = false)
  map.on("style.load", () => styled.value = true)
  return styled
}

/**
 * The place of the page the sheet shows, marked with its label, and today's other labels hidden meanwhile, so it's
 * the one place named
 */
const showFocus = (map: MapLibre, state: MapState, styled: Read<boolean>) => {
  const element = document.createElement("div")
  element.className = "focus-marker"
  const marker = new Marker({ element, anchor: "center" })
  watch([state.page, state.focus, styled], () => {
    const focus = state.focus.value?.view === viewOf(state.page.value) ? state.focus.value : undefined
    if (styled.value)
      for (const layer of ["event-labels", "yours-labels"])
        map.setLayoutProperty(layer, "visibility", focus ? "none" : "visible")
    if (!focus)
      return void marker.remove()
    const { place: { lon, lat }, label } = focus
    element.textContent = label
    marker.setLngLat([lon, lat]).addTo(map)
  })
}

/**
 * MapLibre's compact credits, folded to their button until it's pressed: MapLibre's own open as the map first has
 * credits to give, across the top where the CSS puts them, over the map left above a tall sheet, until the map's
 * first dragged
 */
const foldedCredits = () => {
  const credits = new AttributionControl({ compact: true })
  const update = credits._updateCompact
  credits._updateCompact = () => {
    const wasCompact = credits._container.classList.contains("maplibregl-compact")
    update()
    if (!wasCompact)
      credits._updateCompactMinimize()
  }
  return credits
}

/** Where a trip's end is, or "you" wherever you've got to */
const endKey = (place: Place | undefined) =>
  place?.isYou ? "you" : place && `${place.lat},${place.lon}`

// The zoom a spot opens at at least, and a trip or a route at most
const SPOT_ZOOM = 16
const TRIP_ZOOM = 16.5

/**
 * Moves the camera to points, clear of the panel by the padding: all of them in sight, zoomed in no further than
 * `most`, and centered on them, or on `at` where they all fit at `most`, as a building's outline does round its spot
 */
const aimAt = (map: MapLibre, padding: Padding, points: Coordinates[], most: number, at?: Coordinates) => {
  // maplibre fits bounds within the padding it's given and the map's own together, and its ease to a padding far from
  // the map's can leave it NaN, stuck moving, so the panel's is set as the map's alone
  map.setPadding(padding)
  const lons = points.map(([lon]) => lon)
  const lats = points.map(([, lat]) => lat)
  const fit = points.length > 1 ? map.cameraForBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]]) : undefined
  const zoom = Math.min(fit?.zoom ?? most, most)
  map.easeTo({ center: zoom === most ? at ?? fit?.center ?? points[0] : fit!.center, zoom })
}

/** A box's south-west and north-east corners, as lon, lat */
const cornersOf = ([west, south, east, north]: Box): Coordinates[] =>
  [[west, south], [east, north]]

/**
 * The camera follows the page shown and nothing else: its place, its whole extent where it's large, its stop, its
 * bus, the route picked on Buses, or for directions the whole trip. It moves once as a page opens, and again only when
 * what that page shows is another place, bus, route, or way there (aimed in camera.mts), so a trip planned again with
 * fresher times, a bus moving on, a clock tick, or a page no longer shown never moves it. What it moved to is kept in
 * sight as the sheet moves (framing in camera.mts) until the map is touched
 */
const followPage = (map: MapLibre, state: MapState, show: Show, busAt: (id: string) => Coordinates | undefined) => {
  let held: Aim | undefined
  // The camera as the home last had it, kept as a page opens over the home, and eased back to as the home's shown
  // again after a page that moved it (CAM-09)
  let home = { center: OPENING as Coordinates | ReturnType<MapLibre["getCenter"]>, zoom: OPENING_ZOOM, bearing: 0, pitch: 0 }
  let wasHome = false
  watch(() => {
    const page = state.page.value
    const view = viewOf(page)
    if (page && wasHome)
      home = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }
    if (!page && held && !wasHome)
      show(padding => map.easeTo({ ...home, padding }))
    wasHome = !page
    const focus = state.focus.value?.view === view ? state.focus.value : undefined
    const stop = page?.kind === "stop" ? state.feed.value.stops[state.selectedStop.value ?? -1] : undefined
    const bus = page?.kind === "bus" ? state.vehicles.value.find(vehicle => vehicle.id === page.id) : undefined
    const route = page?.kind === "buses" ? state.pickedRoute.value : undefined
    const itinerary = page?.kind === "directions" ? state.itinerary.value : undefined
    const paths = itinerary ? state.legPaths.value.flatMap(path => path.coordinates) : []
    const spot = focus?.place ?? stop
    const target =
      spot          ? `${spot.lon},${spot.lat}` :
      bus           ? `bus ${bus.id}` :
      route         ? `route ${route}` :
      paths.length  ? `${endKey(state.from.value)} ${endKey(state.to.value)} ${wayKey(itinerary!)}` :
                      undefined
    const { held: next, move } = aimed(held, { view, target })
    held = next
    if (!move)
      return
    if (spot) {
      const at: Coordinates = [spot.lon, spot.lat]
      // A place the gazetteer outlines is all framed, as a wood or the campus is far larger than any screen at zoom 16
      const named = focus && gazetteerPlaceOf(state.gazetteer.peek(), focus.place.name)
      const extent = named?.at[0] === at[0] && named.at[1] === at[1] ? named.extent : undefined
      show(padding => aimAt(map, padding, extent ? [...cornersOf(extent), at] : [at], Math.max(map.getZoom(), SPOT_ZOOM), at))
    }
    else if (bus)
      // Wherever it's drawn by then, as it moves on
      show(padding => aimAt(map, padding, [busAt(bus.id) ?? [bus.lon, bus.lat]], Math.max(map.getZoom(), SPOT_ZOOM)))
    else if (route) {
      const { trips, shapes } = state.feed.peek()
      const points = [...new Set(trips.filter(trip => trip.route === route).map(trip => trip.shape))].flatMap(shape => shapes[shape] ?? [])
      show(padding => aimAt(map, padding, points, TRIP_ZOOM))
    }
    else
      show(padding => aimAt(map, padding, paths, TRIP_ZOOM))
  })
}

// maplibre finds its worker with a computed URL that vite can't see, so bundle it as a worker explicitly
setWorkerUrl(workerUrl)

/** Where the map opens, on campus */
const OPENING: Coordinates = [CAMPUS.lon, CAMPUS.lat]
const OPENING_ZOOM = 14.5

/** How many of a source's failed tiles are remembered to ask for again, about what a few screens of them hold */
const MAX_FAILED = 256

/**
 * Draws the map, following the data as newer builds swap it in: the timetable's stops and routes, the model the
 * buses are driven by, the gazetteer taps are named from, the laundry and dining buildings, and which week's tiles
 * are ours
 */
export const createMap = (
  container: HTMLElement,
  panel: HTMLElement,
  state: MapState,
  onTap: (tap: Tap) => void
) => {
  // The style's tiles, ours where we have them, from the folder of the week the data names
  let version = state.tiles.peek().version
  addProtocol(PROTOCOL, tileLoader(version))
  // Glyphs outside the ranges kept with our style come from where it says
  let upstream: string | undefined
  let map: MapLibre
  try {
    map = new MapLibre({
      container,
      center: OPENING,
      zoom: OPENING_ZOOM,
      attributionControl: false,
      transformRequest: (url, type) => {
        if (type === "Glyphs")
          return { url: glyphsFrom(url, upstream) }
        if (type === "SpriteJSON" || type === "SpriteImage")
          return { url: spriteFrom(url, location.origin) }
      }
    })
  }
  catch (error) {
    // No WebGL, as a browser with no GPU has none: the map says so where it would be, and the sheet works without
    // it (CAM-12)
    if (!(error instanceof GPUInitializationError))
      throw error
    const notice = document.createElement("p")
    notice.className = "map-unavailable"
    notice.setAttribute("role", "status")
    notice.textContent = "This browser can't draw the map. Search and directions still work."
    container.replaceChildren(notice)
    return
  }
  // Our style as loaded, keeping what the map added to the one before: the sources and layers that aren't the style's
  const transformStyle = (previous: StyleSpecification | undefined, style: StyleSpecification) => {
    upstream = upstreamGlyphs(style)
    const ours = Object.entries(previous?.sources ?? {}).filter(([id]) => !(id in style.sources))
    return hostedAt({
      ...style,
      sources: { ...style.sources, ...Object.fromEntries(ours) },
      layers: [...style.layers, ...previous?.layers.filter(layer => "source" in layer && ours.some(([id]) => id === layer.source)) ?? []]
    }, location.origin)
  }
  // A newer build's style comes in as the differences from the one showing, so nothing flickers. It's loaded together
  // with its manifest, so the map never applies a style it doesn't have
  let styleUrl: string | undefined
  const styled = styledOf(map)
  // The map has no style, so draws nothing, until its first loads (state/data.mts)
  watch([state.style, styled], () => {
    const loaded = state.style.value
    if (!loaded || loaded.url === styleUrl || !styled.value)
      return
    styleUrl = loaded.url
    map.setStyle(loaded.style, { transformStyle })
  })
  // The points of interest Liberty's sprite has no icon for, drawn as they're needed, before MapLibre would warn of
  // them as missing
  map.setMissingStyleImageResolver(id => {
    if ((DRAWN_ICONS as readonly string[]).includes(id))
      map.addImage(id, poiIcon(id as typeof DRAWN_ICONS[number]), { pixelRatio: DENSITY })
  })
  // A newer week's tiles are loaded afresh, each showing in place of the one before it as it comes
  watch([state.tiles], () => {
    if (state.tiles.value.version === version)
      return
    version = state.tiles.value.version
    addProtocol(PROTOCOL, tileLoader(version))
    for (const [id, source] of Object.entries(map.getStyle()?.sources ?? {}))
      if ("tiles" in source && source.tiles?.some(tile => tile.startsWith(`${PROTOCOL}://`)))
        map.refreshTiles(id)
  })
  // A tile that fails to load, as every one does offline, stays failed, so those that have, ours and anyone's, are
  // asked for again as the browser comes back online, each by its id, the latest few hundred of a source (LOAD-06)
  const failed = new Map<string, { x: number, y: number, z: number }[]>()
  // A source's error for a tile says the tile and the source, which the event's type leaves out
  map.on("error", (event: ErrorEvent & { tile?: Tile, sourceId?: string }) => {
    const { tile, sourceId } = event
    if (tile && sourceId)
      failed.set(sourceId, [...failed.get(sourceId) ?? [], tile.tileID.canonical].slice(-MAX_FAILED))
  })
  addEventListener("online", () => {
    for (const [source, tiles] of failed)
      if (map.getSource(source))
        map.refreshTiles(source, tiles)
    failed.clear()
  })
  map.addControl(foldedCredits(), "bottom-right")
  map.addControl(new NavigationControl({ visualizePitch: true }), "top-right")
  // Buses are only drawn once the map has loaded, but the location button is wanted right away
  let busPosition: (id: string) => Coordinates | undefined = () => undefined
  const { show, padding } = framing(container, panel, covering, () => viewOf(state.page.peek()))
  const drawYou = showYou(map, padding, state, id => busPosition(id))
  // Campus, centered in the map the sheet leaves in sight as the map opens there, and eased back there as the sheet
  // moves until a page shows something else or the map's touched
  show(padding => aimAt(map, padding, [OPENING], map.getZoom()))
  dropPins(map, state)

  map.on("load", () => {
    addLayers(map)
    listenForTaps(map, state, onTap)
    drawLayers(map, state, styled)
    drawItinerary(map, state, styled)
    showFocus(map, state, styled)
    followPage(map, state, show, id => busPosition(id))
    showStatus(map, state, show, styled)

    busPosition = animateBuses(map, state.feed, state.drawn, state.focusedBuses)
    drawYou()
  })

  return { map }
}
