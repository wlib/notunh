// Offline first: every page, its code, and its data are answered from the cache at once, and the network is checked
// behind them, by bruh's shell (bruh/sw), which keeps a newer copy of a page only once everything it names is kept,
// tells the page's windows, and keeps hashed files until no generation needs them. What's here is what the shell
// can't know: which requests are pages, the icons, hashed files, or live, which page each address opens, what to give
// up when the quota is hit, and when the worker installs, activates, and revalidates. Live data (/api/) is never
// cached

import { type Capabilities, type FetchLike, shell } from "bruh/sw"
import { TILES_FOLDER } from "../map/basemap/tiles.mts"
import { STYLE_ROOT } from "../map/basemap/style.mts"

type Extendable = { waitUntil(promise: Promise<unknown>): void }
type MessageLike = Extendable & { data: unknown }

/** What the worker uses of its global scope, so tests can hand it one of their own */
export type Scope = {
  addEventListener(type: "install" | "activate", listener: (event: Extendable) => void): void,
  addEventListener(type: "fetch", listener: (event: FetchLike) => void): void,
  addEventListener(type: "message", listener: (event: MessageLike) => void): void,
  skipWaiting(): Promise<void>,
  clients:  Capabilities["clients"] & { claim(): Promise<void> },
  caches:   { open(name: string): ReturnType<Capabilities["cache"]>, keys(): Promise<string[]>, delete(name: string): Promise<boolean> },
  fetch:    Capabilities["fetch"],
  location: { origin: string }
}

// What the cache keeps has a version, as all data that outlives its code does (src/shared/format.mts), said in its
// name, as a cache has nowhere else to say it. It's bumped whenever what's kept changes meaning. Nothing upgrades an
// older version's cache, which activating deletes, to be filled again from the network; the first worker's pages
// named only their code and loaded their data by URL, so what they need can't be told, and they're fetched afresh
// like pages not visited yet. Any other cache is left as it is: a newer version's, which only a newer worker reads,
// and the reminders', which pages write too (src/reminders/browser/store.mts)
const VERSION = 2
const CACHE = `app-v${VERSION}`

/** Whether a cache is an older version's of this one */
const isOlderCache = (name: string) => {
  const [, version] = name.match(/^app-v(\d+)$/) ?? []
  return version !== undefined && +version < VERSION
}
/** How long a page fetch, a staging, or a put behind an answer may take, bodies included, as long as a page's loads */
const DEADLINE_MS = 60_000

/**
 * The page a path is served by: each laundry room's, like /laundry/adams-tower/, is the laundry page, each pin's, like
 * /p/abc, the pin page, and each of the map's pages, like /map/place/Kingsbury+Hall, the map
 */
export const pageOf = (pathname: string) =>
  pathname.startsWith("/laundry/") ? "/laundry/" :
  pathname.startsWith("/p/")       ? "/p/" :
  pathname.startsWith("/map/")     ? "/map/" :
                                     pathname

/** Which kept paths are pages, which pruning never deletes */
const isPage = (pathname: string) =>
  pathname.endsWith("/")

/** Files of a fixed name, kept and fetched fresh: the icons, the web manifest, and the front door's picture */
export const isBrandAsset = (pathname: string) =>
  pathname === "/manifest.webmanifest" || /^\/icon(-\d+(-maskable)?)?\.(svg|png)$/.test(pathname) || pathname.startsWith("/home/")

/** Where the build puts files named by their content hash or their data version, so a URL's bytes never change */
export const isHashed = (pathname: string) =>
  pathname.startsWith("/assets/") || pathname.startsWith("/data/")

// What can be deleted when the origin's quota is hit, after what no generation needs, cheapest to refill first: the
// map tiles, then the style's fonts and sprites. Pages, what they name, and style.json itself always stay
const SURRENDERABLE = [
  (pathname: string) => pathname.startsWith(TILES_FOLDER),
  (pathname: string) => pathname.startsWith(STYLE_ROOT) && !pathname.endsWith("/style.json")
]

/** How a file of the origin is kept, if it is: fetched fresh and kept, as a brand asset is, or kept as it is, as a hashed one */
const keptAs = (pathname: string) =>
  isBrandAsset(pathname) ? "brand" :
  isHashed(pathname)     ? "hashed" :
                           undefined

export const start = (scope: Scope) => {
  const { origin } = scope.location
  const open = () => scope.caches.open(CACHE)
  const sw = shell(
    { cache: open, fetch: scope.fetch, clients: scope.clients, origin, deadline: DEADLINE_MS },
    { pageOf, isPage, isBrand: isBrandAsset, surrender: SURRENDERABLE }
  )

  // The home page is staged whole at install, to show offline in place of any page not visited yet
  scope.addEventListener("install", event => {
    event.waitUntil(sw.revalidate("/").then(() => scope.skipWaiting()))
  })

  scope.addEventListener("activate", event => {
    event.waitUntil(
      sw.serially(async () => {
        for (const name of (await scope.caches.keys()).filter(isOlderCache))
          await scope.caches.delete(name)
        await scope.clients.claim()
        await sw.prune(await open())
      })
    )
  })

  // A first visit's page loaded what it did before the worker controlled it, so the worker never answered it, and it
  // tells the worker each file once it does (build.mts). Each the worker would have kept is kept now, as it would have
  // been, found in the HTTP cache where the page just downloaded it
  const adopt = async (path: string) => {
    const url = new URL(path, origin)
    if (url.origin !== origin || !keptAs(url.pathname) || await (await open()).match(url.href))
      return
    await sw.store(new Request(url.href), await sw.download(url.href))
  }

  // A page asks for its copy to be revalidated, as on coming back into view, since a window that never navigates
  // would otherwise never learn of a newer build. The copy is fetched at once, as a navigation's is, and taken in
  // when the queue reaches it
  scope.addEventListener("message", event => {
    const { revalidate: path, keep } = Object(event.data) as { revalidate?: unknown, keep?: unknown }
    if (typeof path === "string")
      event.waitUntil(sw.revalidate(pageOf(new URL(path, origin).pathname)).catch(() => {}))
    if (Array.isArray(keep))
      event.waitUntil(Promise.all(keep.filter(path => typeof path === "string").map(path => adopt(path).catch(() => {}))))
  })

  // The API is live, so it's never cached. Every navigation is a page's: an address opened is answered with its page,
  // never the address itself, as a pin's, or one of the map's pages, is the page with that link's preview in its head
  // (worker/preview.mts), which isn't the page to keep. The icons, the web manifest, and the front door's picture keep
  // fixed names, so they're fetched fresh. Hashed files are code, data, the map's style and tiles, and the dining,
  // course and prerequisites files. Nothing else on the origin is kept
  const classify = (request: Request) => {
    const url = new URL(request.url)
    return request.method !== "GET" || url.origin !== origin || url.pathname.startsWith("/api/") ? "live" :
           request.mode === "navigate"                                                           ? "page" :
                                                                                                   keptAs(url.pathname) ?? "live"
  }
  // Offline, a page not visited yet is the home page, which says so (index.html.tsx)
  const handle = sw.fetchHandler({ classify, home: "/" })
  // A request the worker leaves alone, WebKit loads from a page it controls past the HTTP cache, so an image of the
  // origin that isn't kept, like a building's photo, would download whole on every launch. The worker fetches it
  // instead, through the HTTP cache
  scope.addEventListener("fetch", event => {
    const { request } = event
    if (request.destination === "image" && new URL(request.url).origin === origin && classify(request) === "live")
      event.respondWith(scope.fetch(request))
    else
      handle(event)
  })
}
