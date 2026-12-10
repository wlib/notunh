// notunh's service worker as its policy makes it (src/sw/worker.mts): which page each address opens, what's a page, an
// icon, a hashed file, or live, the home page offline, what's given up under a full quota, and its listeners. How
// pages are staged, kept whole, retained and pruned is bruh's shell (bruh/sw), tested there against a worker with this
// same policy

import { test, expect, vi, beforeEach, afterEach } from "vitest"
import fc from "fast-check"
import type { Generation, Retain } from "../../src/shell/manifest.mts"
import { RELEASE } from "./page.mts"
import { type Window, OLD_CACHE, file, page, worker } from "./sw.mts"
import { CACHE as REMINDERS } from "../../src/reminders/browser/store.mts"

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
})

afterEach(() => {
  vi.useRealTimers()
})

const offline = () => Promise.reject(new TypeError("Load failed"))
const textOf = async (response: Promise<Response>) => (await response).text()
const html = async (response: Response) => response.clone().text()
const LATER = "2026-10-19T08:00:00.000Z"

/** What a window runs: its code and data, and what its data keeps */
const generation = (code: string[], data: Record<string, string> = {}, retain: Retain = {}): Generation =>
  ({ build: { release: RELEASE, code, data }, retain: { required: [], files: [], folders: [], ...retain } })

const window = (path: string, code: string[], data?: Record<string, string>, retain?: Retain): Window =>
  ({ path, generation: generation(code, data, retain) })

//#region Serving pages

test("a page we have comes from the cache at once, however long the network takes, which is checked behind it by its own path, past the browser's cache", async () => {
  let answer: (response: Response) => void = () => {}
  const inits: (RequestInit | undefined)[] = []
  const sw = worker((path, init) => {
    // The page itself, never the address opened, which may be the page with a link's preview in its head
    expect(path).not.toContain("?")
    if (path !== "/map/")
      return Promise.resolve(file(path))
    inits.push(init)
    return new Promise(resolve => answer = resolve)
  }, [window("/map/", ["/assets/old-AAAAAAAA.js"]), { path: "/" }, { path: "/laundry/adams-tower/" }])
  sw.entries.set("/map/", page(["/assets/old-AAAAAAAA.js"], { gtfs: "/assets/gtfs-AAAAAAAA.json" }))
  const { response, done } = sw.navigate("/map/place/Kingsbury+Hall")
  expect(await textOf(response)).toContain("old-AAAAAAAA")
  expect(inits).toEqual([{ cache: "no-cache", signal: expect.any(AbortSignal) }])

  // The network's newer copy is kept once everything it names is. The copy before becomes the page's previous
  // generation, and only then is the newer one sent to the page's windows
  const next = page(["/assets/old-AAAAAAAA.js"], { gtfs: "/assets/gtfs-BBBBBBBB.json" }, LATER)
  answer(next.clone())
  await done
  expect(await html(sw.entries.get("/map/")!)).toContain("gtfs-BBBBBBBB")
  expect(await html(sw.entries.get("/map/?gen=prev")!)).toContain("gtfs-AAAAAAAA")
  expect(sw.messages).toEqual([{ window: "/map/", page: await next.text(), cached: expect.arrayContaining(["/map/", "/assets/old-AAAAAAAA.js", "/assets/gtfs-BBBBBBBB.json"]) }])
})

test("a newer laundry page is sent to every room's window, and no other", async () => {
  const sw = worker(async path => path.startsWith("/laundry/") ? page(["/assets/laundry-BBBBBBBB.js"], {}, LATER) : file(path), ["/laundry/", "/laundry/hunter-hall/", "/map/", "/"].map(path => ({ path })))
  sw.entries.set("/laundry/", page(["/assets/laundry-AAAAAAAA.js"]))
  await sw.navigate("/laundry/adams-tower/").done
  expect(sw.messages.map(({ window }) => window)).toEqual(["/laundry/", "/laundry/hunter-hall/"])
})

test("offline, a page is the copy we have, else the home page", async () => {
  const sw = worker(offline)
  sw.entries.set("/", page(["/assets/home-AAAAAAAA.js"]))
  expect(await textOf(sw.navigate("/map/").response)).toContain("home-AAAAAAAA")
  sw.entries.set("/map/", page(["/assets/map-AAAAAAAA.js"]))
  expect(await textOf(sw.navigate("/map/").response)).toContain("map-AAAAAAAA")
  // Each of the map's pages is the map
  expect(await textOf(sw.navigate("/map/section/202610/12496").response)).toContain("map-AAAAAAAA")
})

test("every laundry room is the laundry page, kept once, and offline from any room, even one there's no such room as", async () => {
  const sw = worker(async path => path.startsWith("/laundry/") ? page(["/assets/laundry-AAAAAAAA.js"]) : file(path))
  await sw.navigate("/laundry/adams-tower/").done
  expect(sw.paths().filter(path => path.endsWith("/"))).toEqual(["/laundry/"])

  const stale = worker(async () => new Response("Not found", { status: 404 }))
  stale.entries.set("/laundry/", page(["/assets/laundry-AAAAAAAA.js"]))
  const { response, done } = stale.navigate("/laundry/nonexistent/")
  expect((await response).status).toBe(200)
  await done

  const away = worker(offline)
  away.entries.set("/", page(["/assets/home-AAAAAAAA.js"]))
  away.entries.set("/laundry/", page(["/assets/laundry-AAAAAAAA.js"]))
  expect(await textOf(away.navigate("/laundry/hunter-hall/").response)).toContain("laundry-AAAAAAAA")
})

test("a page asking for its copy to be checked gets the same as a navigation", async () => {
  const sw = worker(async path => path === "/map/" ? page(["/assets/map-BBBBBBBB.js"], {}, LATER) : file(path), [{ path: "/map/?to=x" }])
  sw.entries.set("/map/", page(["/assets/map-AAAAAAAA.js"]))
  await sw.message({ revalidate: "/map/?to=x" }).done
  expect(await html(sw.entries.get("/map/")!)).toContain("map-BBBBBBBB")
  expect(sw.has("/assets/map-BBBBBBBB.js")).toBe(true)
  expect(sw.messages.map(({ window }) => window)).toEqual(["/map/?to=x"])
  // Anything else a page might say is ignored
  await sw.message({ something: "else" }).done
  await sw.message(undefined).done
})

/** A page as the first worker kept it: naming only its code, without a release, as that code loaded its data by URL */
const v1Page = (code: string) =>
  new Response(`<!doctype html><html><head><script type="module" src="${code}"></script></head><body></body></html>`, { headers: { "content-type": "text/html" } })

test("installing keeps the home page whole, and activating lets go of every older cache, and of what nothing needs", async () => {
  let isOffline = false
  const sw = worker(async path =>
    isOffline ? offline() :
    path === "/" ? page(["/assets/home-AAAAAAAA.js"]) :
    path === "/map/" ? page(["/assets/map-BBBBBBBB.js"], { gtfs: "/assets/gtfs-BBBBBBBB.json" }, LATER) :
    path.includes("OLDOLDOL") ? new Response("Not found", { status: 404 }) :
    file(path), [{ path: "/map/" }])
  sw.entries.set("/assets/stale-ZZZZZZZZ.js", new Response("stale"))
  // The reminders' cache, which pages write too, is theirs to keep
  sw.stores.set(REMINDERS, new Map([["/state.json", Response.json({})]]))
  // As the first worker kept them: pages, their code, and the data and maplibre's worker that code loaded by URL
  sw.stores.set(OLD_CACHE, new Map<string, Response>([
    ["/map/", v1Page("/assets/map-OLDOLDOL.js")],
    ["/dining/", v1Page("/assets/dining-OLDOLDOL.js")],
    ["/assets/map-OLDOLDOL.js", new Response("old code")],
    ["/assets/gtfs-OLDOLDOL.json", new Response("old data")],
    ["/assets/maplibre-gl-worker-OLDOLDOL.js", new Response("old worker")]
  ]))
  await sw.install().done
  expect(sw.has("/")).toBe(true)
  expect(sw.has("/assets/home-AAAAAAAA.js")).toBe(true)
  // A newer version's cache, as a newer worker's rolled back from is, and the reminders' aren't this worker's to delete
  sw.stores.set("app-v3", new Map([["/", new Response("newer")]]))
  sw.stores.set("reminders-v1", new Map([["/reminders.json", new Response("{}")]]))
  await sw.activate().done
  expect([...sw.stores.keys()].sort()).toEqual(["app-v2", "app-v3", "reminders-v1"])
  expect(await sw.stores.get("app-v3")!.get("/")!.text()).toBe("newer")
  expect(sw.paths()).toEqual(["/", "/assets/home-AAAAAAAA.js"])
  // What one of the first worker's pages needs can't be told from it. So it isn't served without its data, but
  // fetched afresh and kept whole
  const { response, done } = sw.navigate("/map/")
  expect(await textOf(response)).toContain("map-BBBBBBBB")
  await done
  expect(sw.has("/assets/gtfs-BBBBBBBB.json")).toBe(true)
  // Offline, one not visited since is the home page
  isOffline = true
  expect(await textOf(sw.navigate("/dining/").response)).toContain("home-AAAAAAAA")
})

//#endregion

//#region Serving files

test("the API, other origins, and anything of ours that isn't published as a hashed file or a page are never answered or kept", async () => {
  const sw = worker(async path => file(path))
  for (const url of ["/api/laundry/rooms", "https://tiles.openfreemap.org/planet/1/0/0.pbf", "https://api.prd-1.iq.live.umoiq.com/v2.0/riders/agencies/unh/vehicles", "/robots.txt", "/map/anything.json?x=1"]) {
    const { response } = sw.request(url)
    expect(response).toBeUndefined()
  }
  expect(sw.entries.size).toBe(0)
})

const hash = fc.stringMatching(/^[A-Za-z0-9_-]{8}$/)
const asset = fc.tuple(fc.constantFrom("index.js", "bruh.js", "map/index.js", "maplibre-gl-worker.js", "maplibre-gl.css", "gtfs.json", "menus.json"), hash)
  .map(([file, hash]) => `/assets/${file.replace(".", `-${hash}.`)}`)
const VERSIONS = ["2026-10-03", "2026-10-10", "2026-10-17"]
const tile = fc.tuple(fc.constantFrom(...VERSIONS), fc.constantFrom("openmaptiles", "campus"), fc.integer({ min: 14, max: 16 }), fc.nat(3), fc.nat(3))
  .map(([version, set, z, x, y]) => `/data/map/tiles/${version}/${set}/${z}/${x}/${y}.pbf`)
const styleFile = fc.tuple(fc.constantFrom("AAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBB"), fc.constantFrom("style.json", "sprite.json", "sprite@2x.png", "fonts/Noto%20Sans%20Bold/0-255.pbf"))
  .map(([folder, file]) => `/data/map/${folder}/${file}`)
const food = hash.map(hash => `/data/dining/${hash}${hash}.json`)
const hashed = fc.oneof(asset, tile, styleFile, food)

test("hashed files, code, data, tiles, style, and dining alike, come from the cache with no refresh behind them, and are filled on first use, never letting go of another", async () => {
  await fc.assert(fc.asyncProperty(fc.uniqueArray(hashed, { maxLength: 8 }), fc.array(hashed, { minLength: 1, maxLength: 8 }), async (cached, requested) => {
    const sw = worker(async path => file(path, `new ${path}`))
    for (const path of cached)
      sw.entries.set(path, new Response(`old ${path}`))
    for (const path of requested) {
      const { response, done } = sw.request(path)
      expect(await textOf(response)).toBe(`${cached.includes(path) ? "old" : "new"} ${path}`)
      await done
    }
    expect(sw.paths()).toEqual([...new Set([...cached, ...requested])].sort())
    expect(sw.fetched).toEqual([...new Set(requested.filter(path => !cached.includes(path)))])
  }))
})

test("icons and the manifest are fresh when online, and the copy we have when not", async () => {
  let version = "new"
  const sw = worker(async path => version === "offline" ? offline() : file(path, `${version} ${path}`))
  for (const path of ["/icon.svg", "/icon-180.png", "/icon-512-maskable.png", "/manifest.webmanifest"]) {
    sw.entries.set(path, new Response(`old ${path}`))
    expect(await textOf(sw.request(path).response)).toBe(`new ${path}`)
    version = "offline"
    expect(await textOf(sw.request(path).response)).toBe(`new ${path}`)
    version = "new"
  }
})

test("[SW-05] the front door's picture is answered by the worker and kept, so it shows offline after a visit", async () => {
  let isOffline = false
  const sw = worker(async path => isOffline ? offline() : file(path))
  // What already holds: an icon beside it is answered, and is the copy we have offline
  const icon = sw.request("/icon.svg")
  await icon.response
  await icon.done
  for (const path of ["/home/map-1000.webp", "/home/map-600.webp"]) {
    const online = sw.request(path)
    expect(online.response, `${path} is answered`).toBeDefined()
    await online.response
    await online.done
    isOffline = true
    expect(await textOf(sw.request("/icon.svg").response)).toBe("/icon.svg")
    expect(await textOf(sw.request(path).response)).toBe(path)
    isOffline = false
  }
})

test("[SW-01] what a first visit loaded before the worker was in charge is kept once the page says so, as the worker would have kept it, and nothing else", async () => {
  await fc.assert(fc.asyncProperty(fc.uniqueArray(hashed, { maxLength: 6 }), fc.uniqueArray(hashed, { minLength: 1, maxLength: 8 }), async (cached, loaded) => {
    const sw = worker(async path => file(path, `new ${path}`))
    for (const path of cached)
      sw.entries.set(path, new Response(`old ${path}`))
    const elsewhere = ["/api/laundry/rooms", "/robots.txt", "/map/anything.json?x=1", "https://tiles.openfreemap.org/planet/1/0/0.pbf"]
    await sw.message({ keep: [...loaded, "/home/map-1000.webp", ...elsewhere, 7] }).done
    expect(sw.paths()).toEqual([...new Set([...cached, ...loaded, "/home/map-1000.webp"])].sort())
    // What was kept already is as it was, and nothing else was asked for
    for (const path of cached)
      expect(await textOf(Promise.resolve(sw.entries.get(path)!))).toBe(`old ${path}`)
    expect(sw.fetched.sort()).toEqual([...loaded.filter(path => !cached.includes(path)), "/home/map-1000.webp"].sort())
  }))
})

test("[SW-04] an image of ours that isn't kept, like a building's photo, is fetched by the worker, through the browser's cache, and isn't kept", async () => {
  const inits: (RequestInit | undefined)[] = []
  const sw = worker(async (path, init) => (inits.push(init), file(path)))
  const photo = "/api/photo?src=https%3A%2F%2Fexample.com%2Fa.jpg&w=640"
  const { response, done } = sw.request(photo, "no-cors", "default", undefined, "image")
  expect(await textOf(response)).toBe(photo)
  await done
  expect(inits).toEqual([{ cache: "default" }])
  expect(sw.entries.size).toBe(0)
  // Live data and another origin's images are left alone still
  expect(sw.request("/api/laundry/rooms").response).toBeUndefined()
  expect(sw.request("https://example.com/a.jpg", "no-cors", "default", undefined, "image").response).toBeUndefined()
})

//#endregion

//#region Quota

const opportunistic = fc.oneof(tile, styleFile.filter(path => !path.endsWith("style.json")), food)

test("a full quota never fails a fetch, and the ladder down is run once a storm: what nothing needs, then every tile, then every font and sprite", async () => {
  await fc.assert(fc.asyncProperty(
    fc.uniqueArray(opportunistic, { maxLength: 8 }),
    fc.array(hashed, { minLength: 1, maxLength: 6 }),
    // How many puts the quota has room for, if any, once the ladder has been run
    fc.nat(3),
    async (cached, requested, room) => {
      let isFull = true
      let freed = 0
      const code = ["/assets/map-AAAAAAAA.js"]
      const style = "/data/map/SSSSSSSSSSSSSSSS/style.json"
      const sw = worker(async path => file(path, `new ${path}`), [], { isFull: () => isFull })
      sw.entries.set("/map/", page(code, { style: "/assets/style-AAAAAAAA.json" }))
      sw.entries.set("/assets/style-AAAAAAAA.json", Response.json({ url: style, folders: ["/data/map/SSSSSSSSSSSSSSSS/"] }))
      sw.entries.set(style, new Response("style"))
      sw.entries.set(code[0], new Response("code"))
      for (const path of cached)
        sw.entries.set(path, file(path))
      for (const path of requested) {
        const stored = sw.has(path) ? await sw.entries.get(path)!.clone().text() : undefined
        const { response, done } = sw.request(path)
        expect(await textOf(response)).toBe(stored ?? `new ${path}`)
        await done
        if (stored === undefined && freed++ === room)
          isFull = false
      }
      // The closure is never surrendered
      for (const path of ["/map/", code[0], "/assets/style-AAAAAAAA.json", style])
        expect(sw.has(path)).toBe(true)
      // Surrender is wholesale: of the tiles that were there and weren't asked for again since, either every one is
      // gone or none
      const untouched = cached.filter(path => path.startsWith("/data/map/tiles/") && !requested.includes(path))
      expect([0, untouched.length]).toContain(untouched.filter(path => sw.has(path)).length)
      // The ladder, which begins by asking the windows, is climbed once a storm, however many puts fail
      expect(sw.censuses()).toBeLessThanOrEqual(1)
    }
  ))
})

test("under a full quota what's surrendered goes a rung at a time, each a whole class, only as far as makes room: what nothing needs, then the tiles, then the style's fonts and sprites, and never a page or what it names", async () => {
  const tiles = "/data/map/tiles/2026-10-17/"
  const style = "/data/map/SSSSSSSSSSSSSSSS/"
  const rungs = [
    ["/assets/stale-ZZZZZZZZ.js"],
    [`${tiles}campus/16/0/0.pbf`, `${tiles}campus/16/0/1.pbf`],
    [`${style}sprite.png`, `${style}fonts/Noto%20Sans%20Bold/0-255.pbf`]
  ]
  const closure = ["/map/", "/assets/map-AAAAAAAA.js", "/assets/tiles-AAAAAAAA.json", "/assets/style-AAAAAAAA.json", `${style}style.json`]
  // How many rungs the quota needs surrendered before it has room; past the last, it never does
  for (const needed of [1, 2, 3, 4]) {
    const sw = worker(async path => file(path), [], { isFull: () => needed === 4 || rungs[needed - 1].some(path => sw.has(path)) })
    sw.entries.set("/map/", page(["/assets/map-AAAAAAAA.js"], { tiles: "/assets/tiles-AAAAAAAA.json", style: "/assets/style-AAAAAAAA.json" }))
    sw.entries.set("/assets/tiles-AAAAAAAA.json", Response.json({ folders: [tiles] }))
    sw.entries.set("/assets/style-AAAAAAAA.json", Response.json({ required: [`${style}style.json`], folders: [style] }))
    for (const path of ["/assets/map-AAAAAAAA.js", `${style}style.json`, ...rungs.flat()])
      sw.entries.set(path, file(path))
    const asked = "/assets/x-AAAAAAAA.js"
    const { response, done } = sw.request(asked)
    expect(await textOf(response)).toBe(asked)
    await done
    expect(sw.has(asked)).toBe(needed < 4)
    rungs.forEach((paths, rung) => expect(paths.map(sw.has), `rung ${rung + 1} of ${needed} needed`).toEqual(paths.map(() => rung >= needed)))
    expect(closure.map(sw.has)).toEqual(closure.map(() => true))
  }
})

//#endregion
