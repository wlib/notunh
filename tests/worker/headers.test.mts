// What the Worker tells browsers and the edge to keep of each public GET it answers itself (worker/api.mts and the
// routes under it): a card for good only under its version, laundry at the edge alone, and pages, previews, calendar
// files, and live answers never in a browser, since the zone's Browser Cache TTL raises any shorter `max-age` to its own
// on the way out. The pages' own bodies and heads are tests/worker/preview.test.mts'

import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { app } from "../../worker/api.mts"
import type { Env } from "../../worker/env.mts"
import { ROOMS, pathOf } from "../../src/laundry/rooms.mts"
import curated from "../../src/social/curated.json"
import { slugOf } from "../../src/social/curated.mts"
import { d1 } from "./d1.mts"

afterEach(() => {
  vi.unstubAllGlobals()
})

const PAGE = `<!doctype html><html><head><title>notunh</title><meta name="release" content="2026-10-27T08:00:00.000Z"></head><body><div id="app"><main class="laundry"><header><h1 class="app-title">notunh</h1></header><section class="shell"></section><ul class="rooms"></ul></main></div></body></html>`

const worker = () => {
  const env = {
    DB:          d1(),
    RETAIN_DAYS: 60,
    ASSETS:      { fetch: async (input: RequestInfo | URL) => new URL(new Request(input).url).pathname.endsWith("/") ? new Response(PAGE, { headers: { "content-type": "text/html" } }) : new Response("Not found", { status: 404 }) }
  } as unknown as Env
  return (path: string) => app.fetch(new Request(`https://notunh.app${path}`), env)
}

/** The seconds a browser may keep an answer without asking again, by its cache-control, or 0 where it may not at all */
const browserSeconds = (response: Response) => {
  const control = response.headers.get("cache-control") ?? ""
  return /\bno-store\b|\bno-cache\b/.test(control) ? 0 : +(control.match(/\bmax-age=(\d+)/)?.[1] ?? NaN)
}

/** The edge's cache, holding what it's given, or what it was made with, as a hit */
const edge = (held = new Map<string, Response>()) => ({
  held,
  match: async (request: Request) => held.get(request.url)?.clone(),
  put:   async (request: Request, response: Response) => void held.set(request.url, response)
})

test("whatever the Worker answers short-lived, a page, a calendar file, or live laundry, no browser keeps, so the zone's Browser Cache TTL (4 h), which replaces any shorter max-age, can't stretch it", async () => {
  vi.stubGlobal("caches", { default: edge() })
  const get = worker()
  const paths = [
    "/map/nowhere", "/map/nowhere/at/all", "/p/pin-gone-00000000000", pathOf(ROOMS[0].id),
    `/api/calendar/series/${slugOf(curated[0].title)}.ics`, "/api/calendar/feed/nobody.ics",
    // A room's live answer would ask the vendor, so it's the hit below that's asked
    "/api/laundry/rooms", "/api/health"
  ]
  for (const path of paths) {
    const response = await get(path)
    expect(response.status, path).toBeLessThan(500)
    expect(response.headers.get("cache-control"), path).toMatch(/\bno-store\b/)
  }
})

test("laundry made afresh is kept at the edge and never by a browser", async () => {
  const cache = edge()
  vi.stubGlobal("caches", { default: cache })
  const response = await worker()("/api/laundry/rooms")
  expect(response.status).toBe(200)
  expect(cache.held.get("https://notunh.app/api/laundry/rooms")?.headers.get("cache-control")).toMatch(/^public, s-maxage=\d+$/)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(browserSeconds(response)).toBe(0)
})

test("[SRV-01] laundry answered from the edge's cache is never kept by a browser, whatever the edge says of how long it may be", () =>
  fc.assert(fc.asyncProperty(fc.constantFrom("/api/laundry/rooms", `/api/laundry/rooms/${ROOMS[0].id}`), fc.integer({ min: 1, max: 86_400 }), async (path, seconds) => {
    // A hit as Cloudflare gives one back where the zone has a browser TTL of its own: the body as kept, to be kept on
    const held = new Map([[`https://notunh.app${path}`, Response.json({ at: 0 }, { headers: { "cache-control": `public, max-age=${seconds}` } })]])
    vi.stubGlobal("caches", { default: edge(held) })
    const response = await worker()(`${path}?whatever`)
    // What already holds: the hit is what's answered, by the path alone
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ at: 0 })
    expect(browserSeconds(response)).toBe(0)
  }), { numRuns: 10 })
)
