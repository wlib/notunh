// The browsers a spec runs in, as Playwright fixtures: `test` here in place of @playwright/test's, with `phone` or
// `desktop` for `test.use`. Every context it makes is cut off from the internet by a dead proxy, on Durham's clock,
// standing at Thompson Hall with location allowed, and prepared (`prepare`): its pages keep their map (`exposeMap` in
// support/camera.mts), and their positions are stamped in milliseconds, which Playwright's WebKit stamps in
// microseconds.
//
//   fixture                   the site's server (fixture.mts), of the Worker's app too with `test.use({ hasWorker: true })`
//   worker                    that Worker, where there is one: its mail, its clock, and what its guard refused
//   persistentContext         a context whose storage is a profile on disk, as a phone's is, for a WebKit spec that
//                             writes synced settings and loads again, which a throwaway WebKit context forgets
//   anotherContext(options)   another device in the same browser, as a second phone or a laptop is
//
// A throwaway WebKit context loses what a page put in Cache Storage as the next page loads, unless a service worker
// is active, and your things are kept there (`reminders-v1`, /prefs.json). So every WebKit context made here but the
// persistent one watches for it, and a test in which /prefs.json was written and a later load found it gone fails
// as it ends, saying to use `persistentContext`.
//
// Time: `page.clock.setFixedTime(at)` holds Date still and leaves timers alone, and is what most specs want.
// `page.clock.install()` fakes timers too: go on with `fastForward` in steps of 15 s, never `runFor`, which fires
// every frame of the map and takes minutes for an hour. Neither outlives a reload in WebKit, whose clock starts over
// in the new document, so a spec that reloads sets the time with `skewClock`, which does. No page clock reaches the
// Worker, whose own is moved with POST <worker.origin>/__clock?by=<ms>, nor a service worker

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test as base, devices, type BrowserContext, type BrowserContextOptions, type Page, type Route, type TestInfo } from "@playwright/test"
import { type Fixture, type Worker, startFixture, startWorker } from "../fixture.mts"
import { exposeMap } from "./camera.mts"
import type { Kept } from "../../../src/reminders/reminder.mts"

/** Thompson Hall, where every device stands unless a spec says otherwise */
export const THOMPSON_HALL = { latitude: 43.1361, longitude: -70.9336 }

/** What every device has: no way out of this machine, Durham's clock, and where it is */
const everywhere = {
  proxy:       { server: "http://127.0.0.1:9", bypass: "127.0.0.1" },
  timezoneId:  "America/New_York",
  geolocation: THOMPSON_HALL,
  permissions: ["geolocation"]
}

const { defaultBrowserType, ...iPhone } = devices["iPhone 13"]

/** A phone, as the specs have it, in either engine: `test.use(phone)` */
export const phone = { ...iPhone, ...everywhere }

/** A laptop, where the map's panel is at its side: `test.use(desktop)` */
export const desktop = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, ...everywhere }

//#region What a context is prepared with

/**
 * Positions stamped in milliseconds, as a phone stamps them and the app expects: Playwright's WebKit stamps them in
 * microseconds, by which every fix is thousands of years off and no ride is ever suggested
 */
const millisecondPositions = () => {
  const fixed = (position: GeolocationPosition): GeolocationPosition =>
    position.timestamp > 1e14 ? { coords: position.coords, timestamp: Math.round(position.timestamp / 1000), toJSON: () => ({}) } : position
  const geolocation = navigator.geolocation
  const watchPosition = geolocation.watchPosition.bind(geolocation)
  const getCurrentPosition = geolocation.getCurrentPosition.bind(geolocation)
  geolocation.watchPosition = (success, error, options) => watchPosition(position => success(fixed(position)), error, options)
  geolocation.getCurrentPosition = (success, error, options) => getCurrentPosition(position => success(fixed(position)), error, options)
}

/** Where your things are kept (src/shell/sync.mts), and the mark a page leaves once it has written them */
const KEPT = { cache: "reminders-v1", path: "/prefs.json", mark: "test-prefs-written" }

/** A document a page's browser keeps beside your things, by its path, or nothing before it's kept */
const keptAt = <T,>(page: Page, path: string) =>
  page.evaluate(async ({ cache, path }) => (await (await (await caches.open(cache)).match(path))?.json() as { document: unknown } | undefined)?.document, { cache: KEPT.cache, path }) as Promise<T | undefined>

/**
 * Your things as a page's browser keeps them (src/shell/sync.mts): each key's entry, and the keys written and not yet
 * heard taken by the Worker; nothing before anything is kept. The one place a spec reads where they're kept from
 */
export const keptThings = (page: Page) =>
  keptAt<{ entries: Record<string, { value: unknown }>, unsent: string[] }>(page, KEPT.path)

/** The reminders a page's browser keeps, as its page and service worker share them (src/reminders/browser/store.mts) */
export const keptReminders = async (page: Page) =>
  Object.values((await keptAt<{ reminders: Record<string, Kept> }>(page, "/state.json"))?.reminders ?? {})

/**
 * Has each page say when it loads without the things an earlier page of its origin wrote: the write is marked in
 * localStorage, which a throwaway WebKit context keeps, and a document that starts with the mark and without the
 * entry tells `__dropped`. Emptying the cache on purpose takes the mark with it
 */
const watchKept = ({ cache, path, mark }: typeof KEPT) => {
  const scope = globalThis as unknown as { __dropped?: (url: string) => void }
  const isKept = (request: RequestInfo | URL) =>
    new URL(request instanceof Request ? request.url : request, location.href).pathname === path
  const put = Cache.prototype.put
  Cache.prototype.put = function(request, response) {
    if (isKept(request))
      localStorage.setItem(mark, "1")
    return put.call(this, request, response)
  }
  const remove = Cache.prototype.delete
  Cache.prototype.delete = function(request, options) {
    if (isKept(request))
      localStorage.removeItem(mark)
    return remove.call(this, request, options)
  }
  const removeAll = CacheStorage.prototype.delete
  CacheStorage.prototype.delete = function(name) {
    if (name === cache)
      localStorage.removeItem(mark)
    return removeAll.call(this, name)
  }
  try {
    if (localStorage.getItem(mark))
      void caches.open(cache).then(opened => opened.match(path)).then(entry => {
        if (!entry)
          scope.__dropped?.(location.href)
      })
  }
  catch {}
}

/** The pages of each context that loaded without what an earlier one kept */
const dropped = new WeakMap<BrowserContext, string[]>()

/** The loads of a context that found the things an earlier page kept gone, by their URLs */
export const droppedLoads = (context: BrowserContext): readonly string[] =>
  dropped.get(context) ?? []

/**
 * Prepares a context as every one here is: its pages keep their map, and stamp positions in milliseconds; and with
 * `watched`, it's watched for losing what's kept in Cache Storage. For a context made by hand; the fixtures' are
 * prepared already
 */
export const prepare = async (context: BrowserContext, { watched = false } = {}) => {
  await exposeMap(context)
  await context.addInitScript(millisecondPositions)
  if (watched) {
    const urls: string[] = []
    dropped.set(context, urls)
    await context.exposeFunction("__dropped", (url: string) => void urls.push(url))
    await context.addInitScript(watchKept, KEPT)
  }
  return context
}

/**
 * Fails a test of the harness's own making: as unexpected whatever its mark, as a test marked as failing for a known
 * bug would otherwise pass on this failure, which isn't the bug's
 */
const failUnexpectedly = (testInfo: TestInfo, error: Error) => {
  testInfo.expectedStatus = "passed"
  throw error
}

/** Fails the test for each of a context's loads that lost what was kept, saying what to do about it */
const expectKept = (context: BrowserContext, testInfo: TestInfo) => {
  const urls = droppedLoads(context)
  if (urls.length)
    failUnexpectedly(testInfo, new Error(`This throwaway WebKit context lost ${KEPT.path} from Cache Storage (${KEPT.cache}) between loads, as it does whatever the app did, so what this test saw after loading ${urls.join(", ")} says nothing of the app. Use the persistentContext fixture, whose storage is kept as a phone's is`))
}

//#endregion

//#region Routes that must fire

type Routed = { pattern: string | RegExp, fired: number }

const routes = new WeakMap<TestInfo, Routed[]>()

/**
 * A route that fails the test as it ends if it never fired: once a service worker controls a WebKit page, Playwright
 * sees none of its requests, and a route that answers nothing is a test of nothing. Gives how many times it has
 * fired so far, and `off`, which stops answering and no longer expects to
 */
export const routed = async (target: Page | BrowserContext, pattern: string | RegExp, handler: (route: Route) => unknown) => {
  const expected = routes.get(base.info())
  if (!expected)
    throw new Error("routed() is checked as the test ends by the `test` of support/contexts.mts: use that one")
  const route: Routed = { pattern, fired: 0 }
  const counted = (intercepted: Route) => {
    route.fired++
    return handler(intercepted)
  }
  expected.push(route)
  await target.route(pattern, counted)
  return {
    fired: () => route.fired,
    off:   async () => {
      expected.splice(expected.indexOf(route), 1)
      await target.unroute(pattern, counted)
    }
  }
}

/** This test's routes that haven't fired, by their patterns, each of which fails it as it ends */
export const unfired = () =>
  (routes.get(base.info()) ?? []).filter(({ fired }) => fired === 0).map(({ pattern }) => String(pattern))

//#endregion

//#region A page out of view, and at another time

const setHidden = (page: Page, isHidden: boolean) =>
  page.evaluate(isHidden => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => isHidden ? "hidden" : "visible" })
    Object.defineProperty(document, "hidden", { configurable: true, get: () => isHidden })
    document.dispatchEvent(new Event("visibilitychange"))
  }, isHidden)

/**
 * Takes a page out of view, as another tab or app over it does, which a headless page never says of itself. The
 * document says so until it's shown, and a reload meanwhile is in view again. Frames still run, as they wouldn't
 */
export const hide = (page: Page) =>
  setHidden(page, true)

/** Brings a page back into view */
export const show = (page: Page) =>
  setHidden(page, false)

/**
 * Sets every page of a context ahead by `ms` (or behind), from before each loads: its Date alone, timers running as
 * ever, so nothing waits long. The skew is kept in sessionStorage, so it outlives a reload, as `page.clock` doesn't
 * in WebKit. `moveClock` changes it for a page that's open
 */
export const skewClock = (context: BrowserContext, ms: number) =>
  context.addInitScript(initial => {
    const RealDate = Date
    const kept = sessionStorage.getItem("test-skew")
    let skew = kept === null ? initial : Number(kept)
    sessionStorage.setItem("test-skew", String(skew))
    class Skewed extends RealDate {
      constructor(...given: unknown[]) {
        super(...(given.length ? given : [RealDate.now() + skew]) as [number])
      }
      static now() {
        return RealDate.now() + skew
      }
    }
    Object.assign(globalThis, {
      Date: Skewed,
      __setSkew: (ms: number) => {
        skew = ms
        sessionStorage.setItem("test-skew", String(ms))
      }
    })
  }, ms)

/** Sets an open page's clock ahead by `ms` in all, in place of what `skewClock` set, as time away would have */
export const moveClock = (page: Page, ms: number) =>
  page.evaluate(ms => (globalThis as unknown as { __setSkew: (ms: number) => void }).__setSkew(ms), ms)

/**
 * No signal, or signal again: the site's server unreachable and the browser told so, both, as the server alone
 * leaves `navigator.onLine` true, and the browser alone leaves Playwright's routes answering
 */
export const setOffline = async (context: BrowserContext, fixture: Fixture, isOffline: boolean) => {
  await fixture.setOffline(isOffline)
  await context.setOffline(isOffline)
}

//#endregion

type Options = {
  /** Whether the site's server is of the Worker's app too, started once for all of a file's tests that ask */
  hasWorker: boolean
}

type Fixtures = {
  fixture: Fixture,
  worker: Worker | undefined,
  deviceOptions: BrowserContextOptions,
  persistentContext: BrowserContext,
  anotherContext: (options?: BrowserContextOptions) => Promise<BrowserContext>,
  routesFired: void
}

type WorkerFixtures = {
  startedWorker: () => Promise<Worker>
}

export const test = base.extend<Options & Fixtures, WorkerFixtures>({
  hasWorker: [false, { option: true }],

  // The Worker's app, started for the first test of this process that wants it and stopped after the last
  startedWorker: [async ({}, use) => {
    let started: Promise<Worker> | undefined
    await use(() => started ??= startWorker(process.env.NOTUNH_DIST!))
    ;(await started)?.process.kill()
  }, { scope: "worker" }],

  // One Worker serves a process's tests in turn, so each test leaves its clock right, whatever it moved
  worker: async ({ hasWorker, startedWorker }, use) => {
    const worker = hasWorker ? await startedWorker() : undefined
    await use(worker)
    if (worker)
      await fetch(`${worker.origin}/__clock?to=0`, { method: "POST" })
  },

  fixture: async ({ worker }, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!, { worker: worker?.origin })
    await use(fixture)
    await fixture.close()
  },

  // What `test.use` gave the test's own context, for the contexts made beside it
  deviceOptions: async ({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, timezoneId, locale, colorScheme, geolocation, permissions, proxy, serviceWorkers, offline }, use) => {
    await use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, timezoneId, locale, colorScheme, geolocation, permissions, proxy, serviceWorkers, offline })
  },

  context: async ({ context, browserName }, use, testInfo) => {
    await prepare(context, { watched: browserName === "webkit" })
    await use(context)
    expectKept(context, testInfo)
  },

  persistentContext: async ({ playwright, browserName, channel, headless, deviceOptions }, use) => {
    const profile = mkdtempSync(join(tmpdir(), "notunh-profile-"))
    const context = await playwright[browserName].launchPersistentContext(profile, { ...deviceOptions, channel, headless })
    await prepare(context)
    await use(context)
    await context.close()
    rmSync(profile, { recursive: true, force: true })
  },

  anotherContext: async ({ browser, browserName, deviceOptions }, use, testInfo) => {
    const contexts: BrowserContext[] = []
    await use(async options => {
      const context = await prepare(await browser.newContext({ ...deviceOptions, ...options }), { watched: browserName === "webkit" })
      contexts.push(context)
      return context
    })
    for (const context of contexts) {
      await context.close()
      expectKept(context, testInfo)
    }
  },

  routesFired: [async ({}, use, testInfo) => {
    routes.set(testInfo, [])
    await use()
    const never = routes.get(testInfo)!.filter(({ fired }) => fired === 0).map(({ pattern }) => String(pattern))
    // A test that failed unexpectedly already has its own reason, which this would only bury; one marked as failing
    // that failed may have failed for want of the route, so it's failed unexpectedly
    if (never.length && testInfo.status === testInfo.expectedStatus)
      failUnexpectedly(testInfo, new Error(`${never.length === 1 ? "A route" : "Routes"} never fired: ${never.join(", ")}. A service worker in control of a WebKit page hides its requests from Playwright: block service workers (serviceWorkers: "block"), or fail the request at the site's server (fixture.setStatus, setPortal, setOffline)`))
  }, { auto: true }]
})

export { expect } from "@playwright/test"
