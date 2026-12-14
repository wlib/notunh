import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { type FeedData, serviceDayStart } from "../../src/transit/feed.mts"
import { distance } from "../../src/geo/projection.mts"
import type { Vehicle } from "../../src/transit/observations/umo.mts"
import { itineraryKey, wayKey } from "../../src/routing/plan.mts"
import type { Place } from "../../src/places/search.mts"
import { type Page, pageOf } from "../../src/map/link.mts"
import type { Building } from "../../src/places/buildings.mts"
import places from "../../src/map/places.json"
import { HOUR, localDay } from "../../src/shared/time.mts"
import { fakePage, headOf, leavePage } from "../shell/page.mts"

/** The sentence a refused location is told with (src/map/state/location.mts), which is read only once the page is faked */
const DENIED = expect.stringMatching(/^notunh isn't allowed to see your location/)

// Each run loads the app's state afresh, which is slower than the pure properties
fc.configureGlobal({ numRuns: 25 })

const STALE = 180 // s
const TICK = 15_000
// Midday in Durham, with hours to go before the day changes
const NOON = Date.UTC(2026, 9, 7, 16)
const CENTER = { lat: 43.135, lon: -70.93 }
const MADE = { extract: "2026-10-13", generator: "0000000000000000" }

const FEED: FeedData = {
  version:  "test",
  start:    "2000-01-01",
  end:      "2099-12-31",
  routes:   [{ id: "R", name: "R", long: "Route", color: "#000000", text: "#FFFFFF" }],
  stops:    [{ id: "0", name: "Stop", ...CENTER }],
  services: {},
  trips:    [],
  shapes:   {}
}

// As the map's page names them in development
const DATA = { ...Object.fromEntries(["gtfs", "model", "walk", "gazetteer", "tiles", "style", "places", "events", "rooms"].map(name => [name, `/src/map/${name}.json`])), courses: "/src/courses/courses.json", prereqs: "/src/programs/prereqs.json", parking: "/src/parking/parking.json", menus: "/src/dining/menus.json", profiles: "/src/map/profiles.json" }
const BUILDINGS = places.buildings as Building[]
const PARKING = { sources: { zones: NOON, parkMobile: NOON, osm: NOON }, built: NOON, areas: [{ id: "B", name: "B Lot", permits: ["faculty"], always: false, osm: [], at: [-70.93, 43.13] }] }

const bus = (id: string, secsSinceReport = 0): Vehicle => ({
  id, ...CENTER, heading: 0, kph: 0, secsSinceReport, gpsTime: NOON - secsSinceReport * 1000,
  route: { id: "R" }, dir: null
})

// What stops the state the test made
let stop = () => {}

afterEach(() => {
  stop()
  leavePage()
  vi.restoreAllMocks()
})

/** What sessionStorage holds for a reload within a visit, of a page that was in view (src/shell/lifecycle.mts) */
const CONTINUED = { visit: "{}" }

/**
 * The map's state loaded afresh at a time, with the page opened at a path and query, by default reloaded within a
 * visit, or opened anew with nothing in sessionStorage, or reloaded with what it holds as told. Umo answers with whatever umo.vehicles is set to, or fails while
 * it's undefined. The phone's location is shared as told, each ask for it counted, and files answer for their URLs
 */
const load = async ({ at = NOON, saved = {} as Record<string, unknown>, session = CONTINUED as Record<string, string>, permission = "granted", isUmoUp = true, pathname = "/map/", search = "", files = {} as Record<string, unknown> } = {}) => {
  const navigation = "visit" in session ? "reload" : "navigate"
  const page = fakePage({ at, navigation, saved: Object.fromEntries(Object.entries(saved).map(([key, value]) => [key, JSON.stringify(value)])), session, data: DATA })
  const replaceState = vi.fn()
  vi.stubGlobal("location", { reload: page.reload, pathname, search })
  vi.stubGlobal("history", { state: null, replaceState, pushState: vi.fn() })
  vi.spyOn(console, "error").mockImplementation(() => {})
  let take: PositionCallback | undefined
  let fail: PositionErrorCallback | null | undefined
  let asks = 0
  const umo: { vehicles?: () => Promise<Vehicle[]> } = { vehicles: isUmoUp ? async () => [] : undefined }
  vi.stubGlobal("isSecureContext", true)
  vi.stubGlobal("navigator", {
    locks:       page.locks,
    geolocation: { watchPosition: (callback: PositionCallback, error?: PositionErrorCallback | null) => (take = callback, fail = error, asks++, 1), clearWatch: () => {} },
    permissions: { query: async () => ({ state: permission }) }
  })
  vi.stubGlobal("fetch", async (url: string) => {
    if (url in files)
      return Response.json(files[url])
    // No walking network, so walks are straight lines, as off it
    if (url.includes("walk.json"))
      return Response.json({ made: MADE, vertices: [], edges: [] })
    if (url.includes("gazetteer.json"))
      return Response.json({ made: MADE, places: [] })
    if (url.includes("tiles.json"))
      return Response.json({ version: "2026-10-17", folders: ["/data/map/tiles/2026-10-17/"] })
    if (url.includes("style.json"))
      return Response.json({ url: "/data/map/AAAAAAAAAAAAAAAA/style.json", folders: ["/data/map/AAAAAAAAAAAAAAAA/"] })
    if (url.includes("places.json"))
      return Response.json(places)
    if (url.includes("events.json"))
      return Response.json({ fetched: 0, events: [] })
    if (url.includes("rooms.json"))
      return Response.json({ fetched: 0, spaces: [], days: [] })
    if (url.includes("courses.json"))
      return Response.json({ built: 0, calendar: { fetched: 0, noClass: [], swaps: {}, holidays: [], terms: {} }, terms: [], files: [] })
    if (url.includes("parking.json"))
      return Response.json(PARKING)
    if (url.includes("prereqs.json"))
      return Response.json({ fetched: 0, files: [] })
    if (url.includes("menus.json"))
      return Response.json({ fetched: 0, halls: [], hours: {}, diets: [], contains: [], days: {}, search: "", files: [] })
    if (url.includes("/api/pins"))
      return Response.json([])
    if (!url.endsWith("/vehicles"))
      return Response.json(FEED)
    if (!umo.vehicles)
      throw new TypeError("Load failed")
    return Response.json(await umo.vehicles())
  })
  const { loadMapData } = await import("../../src/map/state/data.mts")
  const { createMapState } = await import("../../src/map/state/map.mts")
  const state = createMapState(await loadMapData())
  stop = state.stop
  const { receive } = await import("../../src/shell/build.mts")
  await vi.advanceTimersByTimeAsync(0)
  return {
    ...state,
    receive,
    umo,
    replaceState,
    storage: page.storage,
    session: page.sessionStorage,
    reload:  page.reload,
    cached:  page.cached,
    /** How many times the browser's been asked for where you are */
    asks: () => asks,
    setVisibility: async (state: DocumentVisibilityState) => {
      page.setVisibility(state)
      await vi.advanceTimersByTimeAsync(0)
    },
    /** Back from the back-forward cache, as iOS resumes an app from memory */
    restore: async () => {
      page.restore()
      await vi.advanceTimersByTimeAsync(0)
    },
    /** The browser's prompt for your location, answered no */
    deny: async () => {
      fail!({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: "" } as GeolocationPositionError)
      await vi.advanceTimersByTimeAsync(0)
    },
    /** A GPS fix from the phone, just taken */
    moveTo: async ({ lat, lon }: { lat: number, lon: number }) => {
      take!({ coords: { latitude: lat, longitude: lon, accuracy: 5, speed: null, heading: null }, timestamp: Date.now() } as GeolocationPosition)
      await vi.advanceTimersByTimeAsync(0)
    }
  }
}

test("a slow calendar refresh cannot undo a removal or replace a newer import", async () => {
  const urls = ["removed", "replaced", "unchanged"].map(name => `https://calendar.example.org/${name}.ics`)
  const calendars = urls.map(url => ({ url, id: url, name: "Old", at: NOON - 7 * HOUR, events: [] }))
  const state = await load({ saved: { calendars } })
  const pending = Promise.withResolvers<Response>()
  const calendar = (name: string) => new Response(`BEGIN:VCALENDAR\r\nX-WR-CALNAME:${name}\r\nEND:VCALENDAR\r\n`)
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => pending.promise.then(response => response.clone()))
  const refreshing = state.refreshCalendars()
  await vi.advanceTimersByTimeAsync(0)
  expect(fetch).toHaveBeenCalledTimes(3)
  state.forgetCalendar(urls[0])
  fetch.mockResolvedValueOnce(calendar("New import"))
  await state.importCalendar({ url: urls[1] })
  pending.resolve(calendar("Refreshed"))
  await refreshing
  expect(state.calendars.peek().map(one => one.name)).toEqual(["New import", "Refreshed"])
})

const ids = (vehicles: readonly Vehicle[]) =>
  vehicles.map(vehicle => vehicle.id)

test("buses drop off as they age, though Umo can't be reached to say so", async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 6 }),
    fc.integer({ min: 0, max: 10 * 60_000 }),
    async (ages, elapsed) => {
      const reports = ages.map((age, i) => bus(`${i}`, age))
      const state = await load()
      state.umo.vehicles = async () => reports
      await vi.advanceTimersByTimeAsync(5_000)
      const updated = state.lastUpdate.peek()!
      state.umo.vehicles = undefined
      await vi.advanceTimersByTimeAsync(elapsed)

      // The clock ticks every 15 s from loading
      const now = NOON + Math.floor((5_000 + elapsed) / TICK) * TICK
      const unheard = Math.max(0, now - updated) / 1000
      expect(ids(state.vehicles.peek())).toEqual(ids(reports.filter(({ secsSinceReport }) => secsSinceReport + unheard < STALE)))
      expect([...state.liveCounts.peek().values()].reduce((sum, count) => sum + count, 0)).toBe(state.vehicles.peek().length)
      expect(state.ageOf(reports[0] ?? bus("x"), Date.now())).toBe((reports[0]?.secsSinceReport ?? 0) + (Date.now() - updated) / 1000)
    }
  ))
})

test("stopping the map's state ends its polling and its watching where you are", async () => {
  const state = await load()
  let asked = 0
  state.umo.vehicles = async () => (asked++, [bus("a")])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(asked).toBeGreaterThan(0)
  const cleared = vi.spyOn(navigator.geolocation, "clearWatch")
  state.stop()
  const before = asked
  await vi.advanceTimersByTimeAsync(60_000)
  expect(asked).toBe(before)
  expect(cleared).toHaveBeenCalled()
})

test("the list of buses is the same list while the same buses are in it", async () => {
  const state = await load()
  const reports = [bus("a", 0), bus("b", 100)]
  state.umo.vehicles = async () => reports
  await vi.advanceTimersByTimeAsync(5_000)
  const list = state.vehicles.peek()
  state.umo.vehicles = undefined
  await vi.advanceTimersByTimeAsync(60_000)
  expect(state.vehicles.peek()).toBe(list)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(ids(state.vehicles.peek())).toEqual(["a"])
})

test("live updates are down once Umo has been quiet for 30 s while the page is in view, until it answers", async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: 5 * 60_000 }),
    fc.integer({ min: 0, max: 50 * 60_000 }),
    fc.integer({ min: 0, max: 2 * 60_000 }),
    async (before, away, after) => {
      const state = await load()
      state.umo.vehicles = async () => [bus("a")]
      await vi.advanceTimersByTimeAsync(0)
      const updated = state.lastUpdate.peek()!
      state.umo.vehicles = undefined
      await vi.advanceTimersByTimeAsync(before)
      await state.setVisibility("hidden")
      await vi.advanceTimersByTimeAsync(away)
      // Coming back gives Umo a moment to answer, unless it had already gone quiet
      const wasDown = NOON + Math.floor(before / TICK) * TICK - updated > 30_000
      await state.setVisibility("visible")
      const resumed = Date.now()
      expect(state.isLiveDown.peek()).toBe(wasDown)
      await vi.advanceTimersByTimeAsync(after)

      // Back in view, the clock reads at once and ticks every 15 s from then
      const now = resumed + Math.floor((Date.now() - resumed) / TICK) * TICK
      expect(state.isLiveDown.peek()).toBe(wasDown || now - Math.max(updated, resumed) > 30_000)

      state.umo.vehicles = async () => [bus("a")]
      await vi.advanceTimersByTimeAsync(5_000)
      expect(state.isLiveDown.peek()).toBe(false)
    }
  ))
})

test("live updates are down when Umo has never answered", async () => {
  const state = await load({ isUmoUp: false })
  expect(state.lastUpdate.peek()).toBeUndefined()
  expect(state.isLiveDown.peek()).toBe(true)
})

test("a ride ends when its bus stops reporting, or Umo stops listing it, and holds off newer code meanwhile", async () => {
  const state = await load()
  const { isBusy } = await import("../../src/shell/lifecycle.mts")
  state.umo.vehicles = async () => [bus("a", 100), bus("b")]
  await vi.advanceTimersByTimeAsync(5_000)
  expect(isBusy.peek()).toBe(false)
  state.ride("a")
  await vi.advanceTimersByTimeAsync(0)
  expect(state.riding.peek()).toBe("a")
  expect(isBusy.peek()).toBe(true)
  state.umo.vehicles = undefined
  await vi.advanceTimersByTimeAsync(60_000)
  expect(state.riding.peek()).toBe("a")
  await vi.advanceTimersByTimeAsync(30_000)
  expect(state.riding.peek()).toBeUndefined()
  expect(isBusy.peek()).toBe(false)

  state.umo.vehicles = async () => [bus("b")]
  await vi.advanceTimersByTimeAsync(5_000)
  state.ride("b")
  state.umo.vehicles = async () => []
  await vi.advanceTimersByTimeAsync(5_000)
  expect(state.riding.peek()).toBeUndefined()
})

test("buses that aged out while Umo was down stay gone after the page is away and back", async () => {
  const state = await load()
  state.umo.vehicles = async () => [bus("a", 100), bus("b")]
  await vi.advanceTimersByTimeAsync(5_000)
  state.umo.vehicles = undefined
  await vi.advanceTimersByTimeAsync(85_000)
  expect(ids(state.vehicles.peek())).toEqual(["b"])
  await state.setVisibility("hidden")
  expect(ids(state.vehicles.peek())).toEqual(["b"])
  await vi.advanceTimersByTimeAsync(120_000)
  await state.setVisibility("visible")
  expect(state.isLiveDown.peek()).toBe(true)
  expect(ids(state.vehicles.peek())).toEqual([])
})

test("a ride outlasts the phone sleeping, until Umo has a chance to answer", async () => {
  const state = await load()
  state.umo.vehicles = async () => [bus("a")]
  await vi.advanceTimersByTimeAsync(5_000)
  state.ride("a")
  await state.setVisibility("hidden")
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  let answer: (vehicles: Vehicle[]) => void = () => {}
  state.umo.vehicles = () => new Promise(resolve => answer = resolve)
  await state.setVisibility("visible")
  expect(state.riding.peek()).toBe("a")
  expect(ids(state.vehicles.peek())).toEqual(["a"])
  answer([bus("a")])
  await vi.advanceTimersByTimeAsync(0)
  expect(state.riding.peek()).toBe("a")
})

test("a ride outlasts a reload, as for newer code, while its bus is still out, and no longer than a ride can", async () => {
  const state = await load()
  state.umo.vehicles = async () => [bus("a")]
  await vi.advanceTimersByTimeAsync(5_000)
  state.ride("a")
  await vi.advanceTimersByTimeAsync(0)
  const saved = { "map-riding": JSON.parse(state.storage.get("map-riding")!) }

  // Until Umo answers, the bus is taken to be out still
  const reloaded = await load({ at: NOON + 60_000, saved, isUmoUp: false })
  expect(reloaded.riding.peek()).toBe("a")
  await vi.advanceTimersByTimeAsync(5_000)
  expect(reloaded.riding.peek()).toBe("a")
  reloaded.umo.vehicles = async () => [bus("a")]
  await vi.advanceTimersByTimeAsync(5_000)
  expect(reloaded.riding.peek()).toBe("a")

  const later = await load({ at: NOON + 60_000, saved, isUmoUp: false })
  later.umo.vehicles = async () => [bus("b")]
  await vi.advanceTimersByTimeAsync(5_000)
  expect(later.riding.peek()).toBeUndefined()

  const muchLater = await load({ at: NOON + 3 * 3_600_000, saved })
  expect(muchLater.riding.peek()).toBeUndefined()
})

const steps = fc.array(
  fc.tuple(fc.integer({ min: -60, max: 60 }), fc.integer({ min: -60, max: 60 })),
  { maxLength: 12 }
)

test("a trip from your location follows you once you've moved 50 m, and a trip from elsewhere stays put", async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), steps, async (isYou, moves) => {
    const start: Place = { ...CENTER, name: isYou ? "Your location" : "Dimond Library", ...isYou ? { isYou: true } : {} }
    const state = await load({ saved: { "map-trip": { day: localDay(NOON), from: start } } })
    let you: Place | undefined
    let here = { ...CENTER }
    for (const [north, east] of moves) {
      here = { lat: here.lat + north * 1e-5, lon: here.lon + east * 1.4e-5 }
      await state.moveTo(here)
      if (!you || distance(you, here) >= 50)
        you = { ...here, name: "Your location", isYou: true }
      expect(state.from.peek()).toEqual(isYou ? you : start)
    }
  }))
})

test("a trip from your location stays put while you're on a bus, and catches up once you're off", async () => {
  const state = await load({ saved: { "map-trip": { day: localDay(NOON), from: { ...CENTER, name: "Your location", isYou: true } } } })
  state.umo.vehicles = async () => [bus("a")]
  await vi.advanceTimersByTimeAsync(5_000)
  state.ride("a")
  const away = { lat: CENTER.lat + 0.01, lon: CENTER.lon }
  await state.moveTo(away)
  expect(state.from.peek()).toMatchObject(CENTER)
  state.ride(undefined)
  await vi.advanceTimersByTimeAsync(0)
  expect(state.from.peek()).toMatchObject(away)
})

test.each(["by", "at"] as const)("a trip survives a same-day reload with its %s constraint until that time passes", async mode => {
  const dimond = { lat: 43.1351, lon: -70.9334, name: "Dimond Library" }
  const state = await load()
  state.from.value = { ...CENTER, name: "Stop" }
  state.to.value = dimond
  const time = (NOON + 4 * 3_600_000) / 1000
  state.arriveBy(time)
  if (mode === "at")
    state.leaveAt(time)
  state.choose("walk")
  await vi.advanceTimersByTimeAsync(0)
  const saved = { "map-trip": JSON.parse(state.storage.get("map-trip")!) }

  const reloaded = await load({ at: NOON + 3 * 3_600_000, saved })
  expect(reloaded.from.peek()).toEqual({ ...CENTER, name: "Stop" })
  expect(reloaded.to.peek()).toEqual(dimond)
  expect(reloaded[mode].peek()).toBe(time)
  expect(reloaded[mode === "by" ? "at" : "by"].peek()).toBeUndefined()
  expect(reloaded.selected.peek()).toBe("walk")

  const late = await load({ at: NOON + 5 * 3_600_000, saved })
  expect(late.to.peek()).toEqual(dimond)
  expect(late[mode].peek()).toBeUndefined()

  const tomorrow = await load({ at: NOON + 24 * 3_600_000, saved })
  expect(tomorrow.from.peek()).toBeUndefined()
  expect(tomorrow.to.peek()).toBeUndefined()
  expect(tomorrow.selected.peek()).toBeUndefined()
})

test("a kept trip from your location is dropped when your location can't be followed, its start left to choose, unasked", async () => {
  const saved = { "map-trip": { day: localDay(NOON), from: { ...CENTER, name: "Your location", isYou: true }, to: { ...CENTER, name: "Stop" } } }
  const state = await load({ saved, permission: "prompt" })
  await vi.advanceTimersByTimeAsync(0)
  expect(state.from.peek()).toBeUndefined()
  expect(state.startsFromYou.peek()).toBe(false)
  expect(state.to.peek()).toEqual({ ...CENTER, name: "Stop" })
  expect(state.asks()).toBe(0)
})

const KINGSBURY = { lat: 43.1361, lon: -70.9339, name: "Kingsbury Hall" }

/** What's in localStorage, as load takes it */
const savedOf = (storage: Map<string, string>) =>
  Object.fromEntries([...storage].map(([key, value]) => [key, JSON.parse(value)]))

// How the map comes to load again after a trip was planned: opened anew, as the Home Screen app is once iOS has let it
// go, or reloaded after the page was put away a while, as it is for newer code or, after an hour, a fresh start
const reopenings = fc.oneof(
  fc.constant({ away: undefined }),
  fc.record({ away: fc.oneof(fc.integer({ min: 0, max: HOUR - 1 }), fc.integer({ min: HOUR, max: 6 * HOUR })) })
)

test("reopened, the map has no destination it wasn't asked for: a trip planned earlier today is taken up only by a reload within its visit", async () => {
  await fc.assert(fc.asyncProperty(reopenings, fc.constantFrom("/map/", "/map/directions", "/map/place/Kingsbury+Hall"), async ({ away }, pathname) => {
    const left = NOON - (away ?? 2 * HOUR)
    const earlier = await load({ at: left, session: {} })
    earlier.to.value = KINGSBURY
    await vi.advanceTimersByTimeAsync(0)
    const saved = savedOf(earlier.storage)
    earlier.stop()

    const session: Record<string, string> = away === undefined ? {} : { visit: JSON.stringify({ left }) }
    const state = await load({ saved, session, pathname })
    const isSameVisit = away !== undefined && away < HOUR
    expect(state.to.peek()).toEqual(isSameVisit ? KINGSBURY : undefined)
    // The page left on, reloaded for a fresh start, is the home; one opened anew is a link asked for
    const isLeftOver = away !== undefined && !isSameVisit
    expect(state.page.peek()).toEqual(isLeftOver ? undefined : pageOf(pathname, ""))
    if (isLeftOver && pathname !== "/map/")
      expect(state.replaceState).toHaveBeenCalledWith(null, "", "/map/")
    else
      expect(state.replaceState).not.toHaveBeenCalled()
  }), { numRuns: 30 })
})

test("resumed from memory, as iOS resumes the Home Screen app, the map keeps its destination within the hour, and after it reloads with none", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 3 * HOUR }), async away => {
    const state = await load({ session: {} })
    state.to.value = KINGSBURY
    await state.setVisibility("hidden")
    await vi.advanceTimersByTimeAsync(away)
    await state.restore()
    if (away < HOUR) {
      expect(state.reload).not.toHaveBeenCalled()
      expect(state.to.peek()).toEqual(KINGSBURY)
      return
    }
    expect(state.reload).toHaveBeenCalledTimes(1)
    state.stop()
    const reloaded = await load({ at: Date.now(), saved: savedOf(state.storage), session: Object.fromEntries(state.session) })
    expect(reloaded.to.peek()).toBeUndefined()
    expect(reloaded.page.peek()).toBeUndefined()
  }), { numRuns: 15 })
})

test("directions start from you from the first, and where you are is asked for only once a destination needs it, never as the map opens", async () => {
  for (const permission of ["granted", "prompt", "denied"] as const) {
    const state = await load({ session: {}, permission })
    expect(state.from.peek()).toBeUndefined()
    expect(state.startsFromYou.peek()).toBe(permission !== "denied")
    // Already allowed, it's watched from the start, as asking again would only be noise
    expect(state.asks()).toBe(permission === "granted" ? 1 : 0)

    state.to.value = KINGSBURY
    await vi.advanceTimersByTimeAsync(0)
    expect(state.asks()).toBe(permission === "denied" ? 0 : 1)
    // Refused, the start is left empty, and the page says why (TRIP-15)
    expect(state.locationProblem.peek()).toEqual(permission === "denied" ? DENIED : undefined)
    if (permission === "denied") {
      expect(state.from.peek()).toBeUndefined()
      expect(state.isLocating.peek()).toBe(false)
      state.stop()
      continue
    }
    expect(state.isLocating.peek()).toBe(true)
    await state.moveTo(CENTER)
    expect(state.from.peek()).toEqual({ ...CENTER, name: "Your location", isYou: true })
    expect(state.isLocating.peek()).toBe(false)
    state.stop()
  }
})

test("[TRIP-15] the browser's prompt for where you are answered no leaves the start empty to choose, and says why", async () => {
  const state = await load({ session: {}, permission: "prompt" })
  state.to.value = KINGSBURY
  await vi.advanceTimersByTimeAsync(0)
  await state.deny()
  expect(state.startsFromYou.peek()).toBe(false)
  expect(state.from.peek()).toBeUndefined()
  expect(state.locationProblem.peek()).toEqual(DENIED)
  expect(state.isLocating.peek()).toBe(false)
})

test("a start chosen, then you again, asks for where you are once there's somewhere to go", async () => {
  const state = await load({ session: {}, permission: "prompt" })
  state.from.value = { ...CENTER, name: "Dimond Library" }
  state.to.value = KINGSBURY
  await vi.advanceTimersByTimeAsync(0)
  expect(state.asks()).toBe(0)
  state.fromYou()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.asks()).toBe(1)
  expect(state.isLocating.peek()).toBe(true)
  await state.moveTo(CENTER)
  expect(state.from.peek()).toEqual({ ...CENTER, name: "Your location", isYou: true })
})

test("swapped before you're found, the trip goes from its destination to where you are, once found", async () => {
  const state = await load({ session: {}, permission: "prompt" })
  state.to.value = KINGSBURY
  await vi.advanceTimersByTimeAsync(0)
  void state.swap()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.from.peek()).toEqual(KINGSBURY)
  expect(state.startsFromYou.peek()).toBe(false)
  await state.moveTo(CENTER)
  expect(state.from.peek()).toEqual(KINGSBURY)
  expect(state.to.peek()).toEqual({ ...CENTER, name: "Your location", isYou: true })
  expect(state.asks()).toBe(1)
  expect(state.locationProblem.peek()).toBeUndefined()
})

const starts = fc.array(
  fc.oneof(
    fc.record({ kind: fc.constant("choose" as const), name: fc.constantFrom("Dimond Library", "Stop") }),
    fc.constant({ kind: "clear" as const }),
    fc.constant({ kind: "you" as const }),
    fc.record({ kind: fc.constant("move" as const), north: fc.integer({ min: -80, max: 80 }), east: fc.integer({ min: -80, max: 80 }) })
  ),
  { maxLength: 12 }
)

test("the start is you, following you, until another's chosen or the field's cleared, and again once you're chosen", async () => {
  await fc.assert(fc.asyncProperty(starts, async steps => {
    const state = await load({ session: {} })
    let start: Place | "you" | undefined = "you"
    let you: Place | undefined
    let here = { ...CENTER }
    for (const step of steps) {
      if (step.kind === "choose")
        state.from.value = start = { ...CENTER, name: step.name }
      else if (step.kind === "clear") {
        // As the field's Clear does (ui/Search.tsx)
        state.from.value = start = undefined
        state.isFromYou.value = false
      }
      else if (step.kind === "you") {
        state.fromYou()
        start = "you"
      }
      else {
        here = { lat: here.lat + step.north * 1e-5, lon: here.lon + step.east * 1.4e-5 }
        await state.moveTo(here)
        if (!you || distance(you, here) >= 50)
          you = { ...here, name: "Your location", isYou: true }
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(state.startsFromYou.peek()).toBe(start === "you")
      expect(state.from.peek()).toEqual(start === "you" ? you : start)
    }
    state.stop()
  }))
})

test("anything else kept under the trip's name is ignored", async () => {
  for (const trip of [null, "trip", 3, [], { day: localDay(NOON), from: { lat: "43", lon: -70, name: "Stop" }, selected: 4 }]) {
    const state = await load({ saved: { "map-trip": trip } })
    expect(state.from.peek()).toBeUndefined()
    expect(state.selected.peek()).toBeUndefined()
  }
})

const today = { day: localDay(NOON), from: { ...CENTER, name: "Stop" }, to: { ...CENTER, name: "Dimond Library" }, selected: "walk" }

test("a link to a building gives directions there from your location, over a kept trip, and only once", async () => {
  await fc.assert(fc.asyncProperty(
    fc.constantFrom(...BUILDINGS),
    fc.boolean(),
    fc.option(fc.constant(today), { nil: undefined }),
    async (building, isByRoom, trip) => {
      const link = isByRoom && building.rooms ? `${building.kind}/${building.rooms.at(-1)}` : building.id
      const state = await load({ search: `?to=${link}`, saved: trip ? { "map-trip": trip } : {} })
      const there = { lat: building.lat, lon: building.lon, name: building.name }
      expect(state.replaceState).toHaveBeenCalledExactlyOnceWith(null, "", "/map/")
      expect(state.to.peek()).toEqual(there)
      expect(state.from.peek()).toBeUndefined()
      expect(state.selected.peek()).toBeUndefined()

      await state.moveTo(CENTER)
      expect(state.from.peek()).toEqual({ ...CENTER, name: "Your location", isYou: true })

      // The page reloads without the link, and keeps the trip as it's since been changed
      state.to.value = { ...CENTER, name: "Stop" }
      await vi.advanceTimersByTimeAsync(0)
      const reloaded = await load({ saved: { "map-trip": JSON.parse(state.storage.get("map-trip")!) } })
      expect(reloaded.to.peek()).toEqual({ ...CENTER, name: "Stop" })
      expect(reloaded.replaceState).not.toHaveBeenCalled()
    }
  ))
})

test("a link to anywhere unknown is dropped, and the kept trip with it left as it was", async () => {
  await fc.assert(fc.asyncProperty(fc.string(), async to => {
    fc.pre(!BUILDINGS.some(building => building.id === to || building.rooms?.some(room => `${building.kind}/${room}` === to)))
    const state = await load({ search: `?${new URLSearchParams({ to })}`, saved: { "map-trip": today } })
    expect(state.replaceState).toHaveBeenCalledExactlyOnceWith(null, "", "/map/")
    expect(state.from.peek()).toEqual(today.from)
    expect(state.to.peek()).toEqual(today.to)
    expect(state.selected.peek()).toBe("walk")
  }), { numRuns: 10 })
})

test("a link asks for your location where it isn't yet shared, and plans from there once it is", async () => {
  const saved = { "map-trip": { ...today, from: { ...CENTER, name: "Your location", isYou: true } } }
  const state = await load({ search: "?to=dining/holloway-commons", saved, permission: "prompt" })
  expect(state.from.peek()).toBeUndefined()
  expect(state.to.peek()).toMatchObject({ name: "Holloway Commons" })
  await state.moveTo(CENTER)
  expect(state.from.peek()).toEqual({ ...CENTER, name: "Your location", isYou: true })
})

/** A spot some meters east and north of the center */
const metersFrom = (east: number, north: number) =>
  ({ lat: CENTER.lat + north / 111_100, lon: CENTER.lon + east / 81_360 })

test("walking from your location, stepping well off the way for a few fixes plans again from there, once", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 3, max: 8 }), async away => {
    const there = { ...metersFrom(400, 0), name: "Dimond Library" }
    const saved = { "map-trip": { day: localDay(NOON), from: { ...CENTER, name: "Your location", isYou: true }, to: there, selected: "walk" } }
    const state = await load({ saved })
    const fixAt = async (spot: { lat: number, lon: number }) => {
      await state.moveTo(spot)
      await vi.advanceTimersByTimeAsync(1000)
    }

    // Along the way, which is followed, though not far enough to plan it again
    for (let meters = 0; meters <= 20; meters += 2)
      await fixAt(metersFrom(meters, 0))
    expect(state.from.peek()).toMatchObject(CENTER)
    expect(state.progress.peek()).toMatchObject({ missed: 0 })
    expect(state.progress.peek()!.distance).toBeGreaterThan(15)
    expect(state.legPaths.peek()[0]).toMatchObject({ via: "estimate" })
    expect(state.legPaths.peek()[0].coordinates[0][0]).toBeCloseTo(metersFrom(state.progress.peek()!.distance, 0).lon, 6)

    // Off it by 40 m, under the 50 m that plans again on its own, until it's clear you've left it
    const off = metersFrom(20, 40)
    const starts = new Set<Place | undefined>()
    for (let i = 0; i < away; i++) {
      await fixAt(off)
      starts.add(state.from.peek())
    }
    expect(starts.size).toBe(2)
    expect(state.from.peek()).toEqual({ ...off, name: "Your location", isYou: true })

    // The new way is followed from its start, short of where it's planned again for having moved on
    for (let step = 1; step <= 10; step++) {
      await fixAt({ lat: off.lat + (there.lat - off.lat) * step / 100, lon: off.lon + (there.lon - off.lon) * step / 100 })
      expect(state.progress.peek()).toMatchObject({ missed: 0 })
    }
    expect(state.from.peek()).toEqual({ ...off, name: "Your location", isYou: true })
  }), { numRuns: 6 })
})

const stopNamed = (id: string, i: number) => ({ id, name: `Stop ${id}`, lat: CENTER.lat + i * 1e-3, lon: CENTER.lon })

test("a newer build's timetable swaps in live, keeping the trip, the itinerary chosen, and the stop selected", async () => {
  await fc.assert(fc.asyncProperty(
    fc.uniqueArray(fc.stringMatching(/^[0-9]{1,3}$/), { minLength: 1, maxLength: 8 }),
    fc.func(fc.integer()),
    fc.nat(),
    fc.boolean(),
    async (ids, order, pick, isKept) => {
      const next = { ...FEED, version: "next", stops: [...ids].sort((a, b) => order(a) - order(b)).map(stopNamed) }
      const feed = { ...FEED, stops: ids.map(stopNamed) }
      const chosen = pick % ids.length
      if (!isKept)
        next.stops = next.stops.filter(stop => stop.id !== ids[chosen])
      const state = await load({ files: { "/src/map/gtfs.json": feed, "/assets/gtfs-BBBBBBBB.json": next } })
      const there = { ...CENTER, name: "Dimond Library" }
      state.from.value = { ...CENTER, name: "Stop" }
      state.to.value = there
      state.choose("walk")
      state.page.value = { kind: "stop", id: ids[chosen] }
      await vi.advanceTimersByTimeAsync(0)
      const trip = state.storage.get("map-trip")

      state.receive(headOf({ ...DATA, gtfs: "/assets/gtfs-BBBBBBBB.json" }))
      await vi.advanceTimersByTimeAsync(0)
      expect(state.feed.peek().version).toBe("next")
      // The page names the stop still, and finds it in the new timetable by its id, or nowhere
      expect(state.selectedStop.peek()).toBe(isKept ? next.stops.findIndex(stop => stop.id === ids[chosen]) : undefined)
      expect(state.selectedStopId.peek()).toBe(ids[chosen])
      expect(state.from.peek()).toEqual({ ...CENTER, name: "Stop" })
      expect(state.to.peek()).toBe(there)
      expect(state.selected.peek()).toBe("walk")
      expect(state.itinerary.peek()?.legs[0]).toMatchObject({ kind: "walk", to: there })
      expect(state.storage.get("map-trip")).toBe(trip)
    }
  ))
})

// A trip along three stops a couple of kilometers apart, each stop placed by its id so renumbering moves none
const stopById = (id: string) => ({ id, name: `Stop ${id}`, lat: CENTER.lat + Number(id) * 0.02, lon: CENTER.lon })
const tripFeed = (ids: string[]): FeedData => ({
  ...FEED,
  stops:    ids.map(stopById),
  services: { daily: { days: 127, start: "2000-01-01", end: "2099-12-31", added: [], removed: [] } },
  trips: [{
    id: "T", route: "R", service: "daily", headsign: "Town", shape: "", timepoints: [],
    stops: ["0", "1", "2"].map(id => ids.indexOf(id)),
    // Leaving a quarter of an hour after noon
    times: [0, 600, 1200].map(seconds => (NOON - serviceDayStart(localDay(NOON))) / 1000 + 900 + seconds)
  }]
})

test("a newer timetable with its stops numbered otherwise keeps the itinerary chosen, by the same stops", async () => {
  const state = await load({ files: { "/src/map/gtfs.json": tripFeed(["0", "1", "2"]), "/assets/gtfs-BBBBBBBB.json": { ...tripFeed(["2", "0", "1"]), version: "next" } } })
  state.from.value = { ...stopById("0"), lat: stopById("0").lat + 0.0005, name: "Home" }
  state.to.value = { ...stopById("2"), lat: stopById("2").lat + 0.0005, name: "Work" }
  await vi.advanceTimersByTimeAsync(0)
  const before = state.itinerary.peek()!
  const ride = before.legs.find(leg => leg.kind === "ride")!
  expect(ride).toMatchObject({ fromPosition: 0, toPosition: 2 })
  state.choose(wayKey(before))
  await vi.advanceTimersByTimeAsync(0)

  state.receive(headOf({ ...DATA, gtfs: "/assets/gtfs-BBBBBBBB.json" }))
  await vi.advanceTimersByTimeAsync(0)
  const feed = state.feed.peek()
  expect(feed.version).toBe("next")
  const after = state.itinerary.peek()!
  const rideAfter = after.legs.find(leg => leg.kind === "ride")!
  // The same itinerary, now over the new timetable's own trip, whose stops are found by the new numbering
  expect(itineraryKey(after)).toBe(itineraryKey(before))
  expect(after).not.toBe(before)
  expect(feed.trips).toContain(rideAfter.run.trip)
  expect([rideAfter.fromPosition, rideAfter.toPosition].map(position => feed.stops[rideAfter.run.trip.stops[position]].id)).toEqual(["0", "2"])
})

test("a later departure of the same way, chosen from your location, stays chosen as you walk to it and its times change", async () => {
  const feed = tripFeed(["0", "1", "2"])
  const [early] = feed.trips
  // The same trip, half an hour later
  const late = { ...early, id: "L", times: early.times.map(time => time + 1800) }
  const state = await load({ files: { "/src/map/gtfs.json": { ...feed, trips: [early, late] } } })
  await state.moveTo({ ...stopById("0"), lat: stopById("0").lat - 0.002 })
  state.to.value = { ...stopById("2"), name: "Work" }
  await vi.advanceTimersByTimeAsync(0)
  const rideOf = () => state.itinerary.peek()?.legs.find(leg => leg.kind === "ride")?.run.trip.id
  const chosen = state.itineraries.peek().find(itinerary => itinerary.legs.some(leg => leg.kind === "ride" && leg.run.trip.id === "L"))!
  expect(state.itineraries.peek()[0]).not.toBe(chosen)
  // One way, its later departure under the best
  expect(state.ways.peek()).toEqual([state.itineraries.peek()])
  state.choose(wayKey(chosen))
  await vi.advanceTimersByTimeAsync(0)
  expect(rideOf()).toBe("L")

  // Far enough toward the stop to plan from there again, a few minutes on
  for (const step of [1, 2, 3]) {
    await state.moveTo({ ...stopById("0"), lat: stopById("0").lat - 0.002 + step * 0.0006 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.from.peek()).toMatchObject({ isYou: true })
    expect(rideOf()).toBe("L")
    expect(state.ways.peek()[0][0]).not.toBe(state.itinerary.peek())
  }
})

test("newer code's data is swapped in where the code running reads it, the code waiting for the reload", async () => {
  const state = await load({ files: { "/assets/gtfs-BBBBBBBB.json": { ...FEED, version: "next" } } })
  const { isNewBuild } = await import("../../src/shell/build.mts")
  state.receive(headOf({ ...DATA, gtfs: "/assets/gtfs-BBBBBBBB.json" }, ["/assets/index-BBBBBBBB.js"]))
  await vi.advanceTimersByTimeAsync(0)
  expect(state.feed.peek().version).toBe("next")
  expect(isNewBuild.peek()).toBe(true)
})

test("newer code's data the code running can't read leaves the data as it is, for the reload that brings both in", async () => {
  const state = await load({ files: { "/assets/gtfs-BBBBBBBB.json": { version: "next" } } })
  state.receive(headOf({ ...DATA, gtfs: "/assets/gtfs-BBBBBBBB.json" }, ["/assets/index-BBBBBBBB.js"]))
  await vi.advanceTimersByTimeAsync(0)
  expect(state.feed.peek().version).toBe("test")
})

test("parking loads with the page, and your permit is kept on this device, one kept before your things were one document included", async () => {
  const state = await load({ saved: { "parking-permit": "faculty" } })
  // Your things are read the first time something shows one of them, and shown once read
  expect(state.permit.value).toBeUndefined()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.parking.value.areas.map(area => area.id)).toEqual(["B"])
  expect(state.permit.value).toBe("faculty")
  /** The permit as the document kept here has it last written */
  const kept = () =>
    (state.cached("reminders-v1", "/prefs.json") as { document: { entries: Record<string, { value: unknown }> } }).document.entries["parking-permit"]?.value
  state.setPermit({ resident: "E" })
  await vi.advanceTimersByTimeAsync(0)
  expect(state.permit.value).toEqual({ resident: "E" })
  expect(kept()).toEqual({ resident: "E" })
  state.setPermit(undefined)
  await vi.advanceTimersByTimeAsync(0)
  expect(kept()).toBeNull()
  expect(state.permit.value).toBeUndefined()
})

test("only the page shown marks where it is on the map, so a page left behind, still ticking, never moves the map", async () => {
  const state = await load()
  const { viewOf } = await import("../../src/map/link.mts")
  const pages: Page[] = [{ kind: "place", name: "Kingsbury Hall" }, { kind: "event", id: "25live:1" }, { kind: "stop", id: "156" }, { kind: "section", term: "202610", crn: "12496" }]
  const spot = (i: number) => ({ place: { lat: 43 + i / 1000, lon: -70.9, name: `Spot ${i}` }, label: `Spot ${i}` })
  fc.assert(fc.property(fc.array(fc.oneof(
    fc.record({ kind: fc.constant("show" as const), page: fc.nat(pages.length - 1) }),
    fc.record({ kind: fc.constant("mark" as const), page: fc.nat(pages.length - 1), spot: fc.option(fc.nat(9), { nil: undefined }) })
  ), { maxLength: 30 }), steps => {
    state.amend(undefined)
    let shown: number | undefined
    let marked: ReturnType<typeof spot> | undefined
    for (const step of steps) {
      if (step.kind === "show") {
        if (shown !== step.page)
          marked = undefined
        shown = step.page
        state.amend(pages[step.page])
      }
      else {
        state.focusAt(pages[step.page], step.spot === undefined ? undefined : spot(step.spot))
        if (step.page === shown)
          marked = step.spot === undefined ? undefined : spot(step.spot)
      }
      const focus = state.focus.peek()
      expect(focus && { place: focus.place, label: focus.label }).toEqual(marked)
      if (focus)
        expect(focus.view).toBe(viewOf(pages[shown!]))
    }
  }))
})
