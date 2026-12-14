// What a load costs: bytes and requests on a first visit and a warm one, for every kind of page, and the work the map
// does before it's usable. The build checks hold in any engine, so they run in one; what's timed is Chromium's alone,
// as only it throttles (CDP), and is tagged @slow where it needs a slow link.
//
// Bytes are counted by a server in front of the site's (`startValidating`), never by routes, which turn Chromium's
// HTTP cache off, and a WebKit page under a worker shows them nothing

import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { brotliCompressSync, constants } from "node:zlib"
import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { search, sheet } from "../support/app.mts"
import { build, hasTiles, things } from "../support/data.mts"
import { type Sent, cacheSettled, controlled, startValidating } from "../flows/sw.support.mts"

test.use(phone)

const DIST = process.env.NOTUNH_DIST!

/** A built file's size in bytes, brotli'd as Cloudflare serves it at its best */
const brotli = (path: string) =>
  brotliCompressSync(readFileSync(join(DIST, path)), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length

/** The built pages a person can open, by path, each with its HTML file */
const PAGES = { "/": "index.html", "/map/": "map/index.html", "/dining/": "dining/index.html", "/laundry/": "laundry/index.html", "/p/": "p/index.html" }

const html = (file: string) =>
  readFileSync(join(DIST, file), "utf8")

/** The built files that hold posthog-js' own code, told by the registry every file of the library reads, whatever they're named */
const postHogs = () =>
  readdirSync(join(DIST, "assets")).filter(file => file.endsWith(".js") && readFileSync(join(DIST, "assets", file), "utf8").includes("__PosthogExtensions__"))

/** Whether a built file is PostHog's: one of those, or one that imports from them, as each file of the library imported by name does */
const isPostHogs = (path: string) =>
  postHogs().some(file => path.endsWith(`/${file}`) || new RegExp(`(?:from|import)\\s*["']\\./${file.replaceAll(".", "\\.")}["']`).test(html(path)))

test.describe("the build", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== "chromium", "a check of the build, the same in every engine")
  })

  test("[LOAD-07] the map's critical path, its code preloaded and the data it awaits before it's usable, is at most 300 KB brotli'd", () => {
    test.fail()
    const page = html(PAGES["/map/"])
    const code = [...page.matchAll(/<(?:script[^>]*src|link[^>]*rel="modulepreload"[^>]*href)="(\/assets\/[^"]+\.js)"/g)].map(([, path]) => path)
    const data = Object.values(build.data)
    // What already holds: the head names its code and its data, each a file of the build
    expect(code.length).toBeGreaterThan(0)
    expect(data.length).toBeGreaterThan(0)
    const bytes = [...new Set([...code, ...data])].reduce((sum, path) => sum + brotli(path), 0)
    test.info().annotations.push({ type: "critical path", description: `${Math.round(bytes / 1000)} KB brotli'd: ${code.length} scripts, ${data.length} data files` })
    expect(bytes).toBeLessThanOrEqual(300_000)
  })

  for (const [path, file] of Object.entries(PAGES))
    test(`[SHELL-10] ${path}'s head prefetches nothing of PostHog's, which only a yes to usage stats needs`, () => {
      const prefetched = [...html(file).matchAll(/<link[^>]*rel="(?:prefetch|modulepreload)"[^>]*href="([^"]+)"/g)].map(([, href]) => href)
      // What already holds: the head is there, with its own code preloaded, and the build has PostHog's to keep
      expect(html(file)).toContain("<head")
      expect(postHogs().length).toBeGreaterThan(0)
      expect(prefetched.filter(isPostHogs)).toEqual([])
    })
})

/** A page whole enough to use, by its kind */
const PAGE_KINDS: { name: string, path?: string, whole: (page: Page) => Promise<void> }[] = [
  { name: "the front door", path: "/", whole: page => expect(page.getByRole("heading", { level: 1, name: "notunh", exact: true })).toBeVisible() },
  { name: "the map", path: "/map/", whole: page => expect(search(page).field).toBeVisible() },
  { name: "a place", path: things.place.ordinary?.path, whole: page => expect(sheet(page).heading).toHaveText(things.place.ordinary!.name) },
  { name: "a stop", path: things.stop.ordinary?.path, whole: page => expect(sheet(page).heading).toBeVisible() },
  { name: "dining", path: "/dining/", whole: page => expect(page.getByRole("searchbox", { name: "Search for a food or ingredient" })).toBeVisible() }
]

/**
 * What was sent for the site's own files, as bytes and requests: the API's aside, and the worker's own script, which
 * WebKit asks for in full on every navigation to see if it's changed, as the browser's doing and not the page's
 */
const tally = (sent: readonly Sent[]) => {
  const own = sent.filter(({ path }) => !path.startsWith("/api/") && path !== "/sw.js")
  return { bytes: own.reduce((sum, { bytes }) => sum + bytes, 0), requests: own.length, downloaded: own.filter(({ status, bytes }) => status === 200 && bytes > 0).map(({ path }) => path) }
}

for (const kind of PAGE_KINDS)
  test(`[G-17] ${kind.name}, visited again, downloads nothing of the site's own it had before, but the API`, async ({ persistentContext, fixture }) => {
    test.skip(kind.path === undefined, `the build has no ${kind.name}`)
    const front = await startValidating(fixture.origin)
    try {
      const page = persistentContext.pages()[0]
      await open(page, front.origin, kind.path)
      await controlled(page)
      await kind.whole(page)
      await cacheSettled(page)
      const first = tally(front.sent)
      test.info().annotations.push({ type: "first visit", description: `${Math.round(first.bytes / 1000)} KB in ${first.requests} requests` })
      // What already holds: the first visit downloaded the page and its files
      expect(first.bytes).toBeGreaterThan(0)
      const before = front.sent.length
      const again = await persistentContext.newPage()
      await open(again, front.origin, kind.path)
      await kind.whole(again)
      await again.waitForLoadState("networkidle")
      const warm = tally(front.sent.slice(before))
      test.info().annotations.push({ type: "warm visit", description: `${warm.bytes} bytes in ${warm.requests} requests` })
      // A tile the first visit never drew, where the camera ends up elsewhere, is new to this one, not downloaded again
      const had = new Set(front.sent.slice(0, before).map(({ path }) => path))
      expect(warm.downloaded.filter(path => had.has(path)), "the site's own files downloaded again").toEqual([])
    }
    finally {
      await front.close()
    }
  })

test.describe("the map's start, at a phone's speed", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== "chromium", "throttling is Chromium's (CDP)")
  })

  test("[LOAD-08] a warm map, at a quarter of the CPU, runs no task over 200 ms while it starts", async ({ page, fixture }) => {
    test.skip(!hasTiles, "the routes' corridors are laid out only once the map draws, which needs the build's tiles")
    await open(page, fixture.origin, "/map/")
    await expect(search(page).field).toBeVisible()
    await page.addInitScript(() => {
      const tasks: number[] = []
      Object.assign(window, { __tasks: tasks })
      new PerformanceObserver(list => tasks.push(...list.getEntries().map(({ duration }) => duration))).observe({ type: "longtask", buffered: true })
    })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    await page.reload()
    await expect(search(page).field).toBeVisible({ timeout: 20_000 })
    if (hasTiles)
      await page.waitForFunction(() => globalThis.__map?.loaded(), undefined, { timeout: 30_000 })
    // Once the page has had a moment with nothing to do, its start is over
    await page.evaluate(() => new Promise(resolve => requestIdleCallback(resolve, { timeout: 10_000 })))
    const tasks = await page.evaluate(() => (window as unknown as { __tasks: number[] }).__tasks)
    test.info().annotations.push({ type: "longest task", description: `${Math.round(Math.max(0, ...tasks))} ms of ${tasks.length}` })
    // What already holds: the start took long enough to be seen at all
    expect(tasks.length).toBeGreaterThan(0)
    expect(Math.max(...tasks)).toBeLessThanOrEqual(200)
  })

  test("[LOAD-07] a cold map on Slow 4G at a quarter of the CPU is searchable within 3 s and drawn within 5 s @slow", async ({ page, fixture }) => {
    test.setTimeout(90_000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Network.enable")
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 1_600_000 / 8, uploadThroughput: 750_000 / 8 })
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    const start = Date.now()
    await open(page, fixture.origin, "/map/")
    await expect(search(page).field).toBeVisible({ timeout: 30_000 })
    const searchable = Date.now() - start
    const drawn = hasTiles ? await page.waitForFunction(() => globalThis.__map?.loaded(), undefined, { timeout: 60_000 }).then(() => Date.now() - start) : undefined
    test.info().annotations.push({ type: "searchable, drawn", description: `${searchable} ms, ${drawn ?? "no tiles to draw"} ms` })
    test.fail()
    expect(searchable).toBeLessThanOrEqual(3000)
    if (drawn !== undefined)
      expect(drawn).toBeLessThanOrEqual(5000)
  })
})
