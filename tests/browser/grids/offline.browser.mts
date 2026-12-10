// Every kind of page with no signal, under the real service worker: visited once, then reloaded offline; opened cold
// offline after only the map was visited; and back online with no reload. A page is whole when it shows what it's
// of, as it did online, and where a page can't be whole, it must say so truly, never pose as another.
//
// Each row loads more than once, so its context keeps its storage as a phone does (`persistentContext`). Under the
// worker a WebKit page shows Playwright no requests, so nothing is routed: offline is the site's server gone and the
// browser told so (`setOffline`), and the clock is the device's, set to a day the build's dining halls have menus for.
// The map itself is judged drawn only where the build has tiles. A browser's HTTP cache answers a file the worker
// never kept for as long as it holds it, in Chromium and in a WebKit profile on disk alike, so a page whole offline is
// also asked what the worker itself keeps of what it read

import type { BrowserContext, Page } from "@playwright/test"
import { type Fixture, open } from "../fixture.mts"
import { expect, phone, setOffline, skewClock, test } from "../support/contexts.mts"
import { search, sheet } from "../support/app.mts"
import { mapReady } from "../support/camera.mts"
import { hasTiles, menuDay, things } from "../support/data.mts"
import { atClock } from "../../../src/shared/time.mts"
import { cacheSettled, cachedPaths, controlled } from "../flows/sw.support.mts"

test.use(phone)

/** The front door's own heading, which no other page has */
const frontDoor = (page: Page) => page.getByRole("heading", { level: 1, name: "notunh", exact: true })

/** How many features the map has drawn, of the base map and of the campus over it */
const drawn = (page: Page) =>
  page.evaluate(() => {
    const features = globalThis.__map!.queryRenderedFeatures()
    return { all: features.length, campus: features.filter(({ source }) => source === "campus").length }
  })

type Row = {
  name:    string,
  path:    string | undefined,
  /** Why the build has no such page, where it hasn't */
  lacks?:  string,
  /** That the page shows what it's of, as it does online */
  whole:   (page: Page) => Promise<void>,
  /** What the worker must keep of what the page read on its one visit, each by a pattern of its path, for the page to be whole without it */
  kept?:   Record<string, RegExp>,
  /** The known bug that keeps it from whole offline after one visit, if any */
  once?:   string,
  /** The known bug of opening it cold offline with only the map visited, if any */
  cold?:   string,
  /** The known bug of coming back online with no reload, if any */
  back?:   string
}

const headed = (name: string | RegExp) => async (page: Page) => {
  await expect(sheet(page).heading).toHaveText(name)
}

const { place, stop, section } = things

const ROWS: Row[] = [
  {
    name:  "the front door",
    path:  "/",
    whole: async page => {
      await expect(frontDoor(page)).toBeVisible()
      await expect.poll(() => page.getByRole("img").first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0), "its picture shows").toBe(true)
    }
  },
  {
    name:  "the map",
    path:  "/map/",
    whole: async page => {
      await expect(search(page).field).toBeVisible()
      await expect(sheet(page).panel.getByRole("link", { name: /^Phone numbers/ }).or(sheet(page).panel.getByRole("button", { name: /^Phone numbers/ })).first()).toBeAttached()
      if (hasTiles) {
        await mapReady(page)
        await expect.poll(async () => (await drawn(page)).all, "the map is drawn").toBeGreaterThan(0)
        await expect.poll(async () => (await drawn(page)).campus, "the campus is drawn over it").toBeGreaterThan(0)
      }
    },
    kept:  hasTiles ? { "a tile": /^\/data\/map\/tiles\//, "the sprite": /^\/data\/map\/[^/]+\/sprite/, "a font": /^\/data\/map\/[^/]+\/.*\.pbf$/ } : undefined
  },
  { name: "a place", path: place.ordinary?.path, lacks: "the build has no building", whole: headed(place.ordinary?.name ?? "") },
  { name: "a stop", path: stop.ordinary?.path, lacks: "the build has no bus stop", whole: headed(new RegExp(stop.ordinary?.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") ?? "")) },
  {
    name:  "a section",
    path:  section.ordinary?.path,
    lacks: "the build has no section",
    whole: headed(section.ordinary?.name ?? ""),
    kept:  { "its term's file": /^\/data\/courses\// }
  },
  {
    name:  "dining",
    path:  "/dining/",
    lacks: menuDay ? undefined : "the build has no menus",
    whole: async page => {
      await expect(page.getByRole("searchbox", { name: "Search for a food or ingredient" })).toBeVisible()
      await expect(page.getByRole("main").getByRole("heading", { level: 2 }).first(), "a station of the meal's menu").toBeVisible()
    },
    kept:  { "the day's menu": /^\/data\/dining\// }
  },
  {
    name:  "the laundry list",
    path:  "/laundry/",
    whole: async page => {
      await expect(page.getByRole("heading", { level: 1 })).toContainText("Laundry")
      await expect(page.getByRole("main").getByRole("link").first()).toBeVisible()
    }
  },
  { name: "phone numbers", path: "/map/phones", whole: async page => {
    await headed("Phone numbers")(page)
    await expect(sheet(page).panel.getByRole("link", { name: /\(603\)/ }).first()).toBeVisible()
  } },
  { name: "You", path: "/map/you", whole: headed("You") }
]

/** A context's first page on the day the halls have menus for, as every row's clock is */
const device = async (context: BrowserContext) => {
  if (menuDay)
    await skewClock(context, atClock(menuDay, "12:00") - Date.now())
  return context.pages()[0]
}

/** Visits a page once, online, until it's whole and the worker has kept all it's going to */
const visit = async (page: Page, fixture: Fixture, row: Row) => {
  await open(page, fixture.origin, row.path)
  await controlled(page)
  await row.whole(page)
  await cacheSettled(page)
}

for (const row of ROWS) {
  test.describe(row.name, () => {
    test.skip(row.path === undefined || row.lacks !== undefined && row.path === "/dining/", row.lacks ?? "")

    test(`${row.once ? `[${row.once}] ` : ""}${row.name}, visited once, is whole again when reloaded with no signal`, async ({ persistentContext, fixture }) => {
      test.fail(row.once !== undefined, row.once)
      const page = await device(persistentContext)
      await visit(page, fixture, row)
      // Every file the page read on its one visit, as asked of the site's server
      const read = [...new Set(fixture.requests)]
      await setOffline(persistentContext, fixture, true)
      await page.reload()
      // What already holds: the worker answers the page itself, at its own address
      expect(new URL(page.url()).pathname).toBe(new URL(row.path!, fixture.origin).pathname)
      await expect(page.locator("body")).not.toBeEmpty()
      await row.whole(page)
      // Whole by the worker's own copy, and not by the browser's HTTP cache, which may have let go of a file by then
      const paths = await cachedPaths(page)
      for (const [what, pattern] of Object.entries(row.kept ?? {})) {
        const wanted = read.filter(path => pattern.test(path))
        expect(wanted.length, `the page read ${what}`).toBeGreaterThan(0)
        expect(wanted.filter(path => !paths.includes(path)), `${what} the page read, which the worker doesn't keep`).toEqual([])
      }
    })

    test(`${row.cold ? `[${row.cold}] ` : ""}${row.name}, opened cold with no signal after only the map was visited, is itself or says it can't be had offline yet, and is never the front door at its address`, async ({ persistentContext, fixture }) => {
      test.fail(row.cold !== undefined, row.cold)
      const page = await device(persistentContext)
      await visit(page, fixture, ROWS[1])
      await setOffline(persistentContext, fixture, true)
      await page.goto(fixture.origin + row.path)
      await page.waitForLoadState("domcontentloaded")
      // The front door is itself only at its own address, typed by a device that has had the map, which it goes on to
      if (row.path === "/") {
        await expect(page).toHaveURL(`${fixture.origin}/map/`)
        return ROWS[1].whole(page).catch(error => hasTiles ? undefined : Promise.reject(error))
      }
      // What every page says of what it can't show offline ends alike: the map's and dining's of their files
      // (`notLoaded` in src/shell/observed.mts), and the front door's of a page not kept (index.html.tsx). The one in
      // sight, as the home kept hidden beneath a page says the same of its students' events
      const notice = page.getByText(/once you're back online/i).filter({ visible: true }).first()
      await expect(async () => {
        const isSaid = await notice.isVisible()
        if (!isSaid)
          await expect(frontDoor(page), "the front door, at another page's address").toBeHidden({ timeout: 1 })
        // Wherever it ended up, the address and the page agree
        if (!isSaid || new URL(page.url()).pathname === new URL(row.path!, fixture.origin).pathname && !await sheet(page).panel.isVisible().catch(() => false))
          expect(new URL(page.url()).pathname).toBe(new URL(row.path!, fixture.origin).pathname)
      }).toPass({ timeout: 10_000 })
      // Itself, unless it has said so by the time it would have been, as a file's failing takes a moment to be said
      if (!await notice.isVisible())
        await row.whole(page).catch(async error => {
          if (!await notice.isVisible())
            throw error
        })
    })

    test(`${row.back ? `[${row.back}] ` : ""}${row.name}, reloaded with no signal, is whole again once the signal's back, with no reload @slow`, async ({ persistentContext, fixture, browserName }) => {
      test.fail(row.back !== undefined, row.back)
      // Whole offline is the row above's; this one starts from wherever that leaves the page
      const page = await device(persistentContext)
      await visit(page, fixture, row)
      const before = row.path === "/map/" && hasTiles ? await drawn(page) : undefined
      await setOffline(persistentContext, fixture, true)
      await page.reload()
      await expect(page.locator("body")).not.toBeEmpty()
      await page.evaluate(() => void ((window as unknown as { __mark?: boolean }).__mark = true))
      await setOffline(persistentContext, fixture, false)
      await row.whole(page)
      expect(await page.evaluate(() => (window as unknown as { __mark?: boolean }).__mark), "the same document, never reloaded").toBe(true)
      if (before && browserName === "webkit") {
        const after = await drawn(page)
        expect(after.all, "as much of the map drawn as on the first visit").toBeGreaterThan(before.all * 0.9)
      }
    })
  })
}
