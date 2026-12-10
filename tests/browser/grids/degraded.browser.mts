// Every page against every way its data can fail: a 404, a 500, a captive portal's sign-in page in place of the data,
// an answer that never comes, and an answer that comes late. A page whose data fails says what failed, keeps what it
// has (what it's for stays usable), and, once the upstream answers again, recovers with no reload. The procedures a
// page calls (You's Send code) fail the same ways, and end in a sentence a person can act on, the control usable again.
// And an answer of our own whose items don't all fit: the items that fit are shown, and nothing throws.
//
// Failures are made at the site's server (`setStatus`, `setPortal`, `setStall`, `setDelay`, `setJson`), not by routes,
// so the cells hold under a service worker too; the worker is blocked all the same, so each load reads the server
// afresh. The clock is the device's, set to a day the build's dining halls have menus for

import type { Page } from "@playwright/test"
import { type Fixture, open } from "../fixture.mts"
import { expect, phone, skewClock, test } from "../support/contexts.mts"
import { search, sheet, you } from "../support/app.mts"
import { mapReady } from "../support/camera.mts"
import { build, hasTiles, listedEvent as listed, menuDay, menuDayFiles as dayFiles, menus, shiftedEvents, things } from "../support/data.mts"
import { anAddress } from "../flows/sync.support.mts"
import { ROOMS } from "../../../src/laundry/rooms.mts"
import { atClock } from "../../../src/shared/time.mts"

test.use({ ...phone, serviceWorkers: "block" })
// A failure, then a recovery on the page's own retries, which come 5 and 15 s after a failure
test.describe.configure({ timeout: 60_000 })


/** A captive portal's sign-in page, as a hotel's or a guest network's answers whatever's asked */
const PORTAL = "<!doctype html><title>Sign in to UNH-Guest</title><h1>Welcome to UNH-Guest</h1><form><button>Accept and connect</button></form>"

/** Words that say something couldn't be had, as any page's notice of a failure does */
const FAILED = /couldn't|can't|unavailable|not (load|reach)|trying again/i

/**
 * What a page says failed, but for live buses, which every page of a context cut off from the internet says are
 * unavailable in time, whatever else fails
 */
const saidFailed = (page: Page) =>
  page.getByText(FAILED).filter({ hasNotText: /Live updates/ })

/** The ways an upstream fails: each made at the site's server, for the paths given, and taken back */
type Failure = { name: string, isSlow?: boolean, fail: (fixture: Fixture, paths: string[]) => Promise<unknown>, mend: (fixture: Fixture, paths: string[]) => Promise<unknown> }

const each = (paths: string[], act: (path: string) => unknown) =>
  Promise.all(paths.map(act))

const FAILURES: Failure[] = [
  { name: "404", isSlow: true, fail: (fixture, paths) => each(paths, path => fixture.setStatus(path, 404)), mend: (fixture, paths) => each(paths, path => fixture.clearStatus(path)) },
  { name: "500", fail: (fixture, paths) => each(paths, path => fixture.setStatus(path, 500)), mend: (fixture, paths) => each(paths, path => fixture.clearStatus(path)) },
  { name: "a captive portal's page", isSlow: true, fail: (fixture, paths) => each(paths, path => fixture.setPortal(path, PORTAL)), mend: (fixture, paths) => each(paths, path => fixture.setPortal(path)) },
  { name: "no answer", fail: (fixture, paths) => each(paths, path => fixture.setStall(path)), mend: (fixture, paths) => each(paths, path => fixture.setStall(path, false)) }
]

/** The map's home, usable: its search, and the lines under it */
const mapUsable = async (page: Page) => {
  await expect(search(page).field).toBeVisible()
  await expect(sheet(page).panel.getByRole("link", { name: /^Phone numbers/ }).or(sheet(page).panel.getByRole("button", { name: /^Phone numbers/ })).first()).toBeAttached()
}

/** The dining page, usable: its search */
const diningUsable = async (page: Page) => {
  await expect(page.getByRole("searchbox", { name: "Search for a food or ingredient" })).toBeVisible()
}

/** A station of the meal's menu, which the dining page shows once it has the day's menu */
const station = (page: Page) =>
  page.getByRole("main").getByRole("heading", { level: 2 }).first()

const stop = things.stop.ordinary

type Row = {
  /** The page and the upstream, as a title says them */
  page:      string,
  upstream:  string,
  path:      string,
  /** The paths that fail, or why the build has none */
  paths:     string[] | string,
  /** Answers given in place of the build's own, before anything fails, so what recovers is of now */
  answers?:  (now: number) => Record<string, unknown>,
  /** What the page is for, usable however its upstream fails */
  usable:    (page: Page) => Promise<void>,
  /** What the page shows once it has the upstream's data */
  recovered: (page: Page) => Promise<void>,
  /** The known bug that keeps the page from saying so, staying usable, or recovering, if any */
  known?:    string,
  /** The known bug that keeps it from saying so where the upstream never answers, in place of `known` */
  stalled?:  string,
  /** The guard the row is, where it passes */
  guard?:    string
}

const ROWS: Row[] = [
  {
    page:      "the map",
    upstream:  "the bus timetable",
    path:      "/map/",
    paths:     [build.data.gtfs],
    usable:    mapUsable,
    recovered: async page => {
      if (!stop)
        return
      await search(page).type(stop.name)
      await expect(search(page).option(stop.name).first(), "a stop, found by its name").toBeVisible()
    }
  },
  {
    page:      "the map",
    upstream:  "the base map's style",
    path:      "/map/",
    paths:     [build.data.style],
    usable:    mapUsable,
    recovered: async page => {
      if (hasTiles)
        await mapReady(page)
    }
  },
  {
    page:      "the map",
    upstream:  "the dining menus",
    path:      "/map/",
    paths:     menus ? [build.data.menus] : "the build has no menus",
    usable:    mapUsable,
    recovered: async page => {
      await expect(sheet(page).panel.getByText(menus!.halls[0].name).first(), "a dining hall on the home").toBeVisible()
    }
  },
  {
    page:      "the map",
    upstream:  "today's events",
    path:      "/map/",
    paths:     listed ? [build.data.events] : "the build has no placed event that's no game",
    answers:   now => ({ [build.data.events]: shiftedEvents(now) }),
    usable:    mapUsable,
    recovered: async page => {
      await expect(sheet(page).panel.getByText(listed!.title).filter({ visible: true }).first(), "today's first event on the home").toBeVisible()
    }
  },
  {
    page:      "dining",
    upstream:  "the menus",
    path:      "/dining/",
    paths:     menus ? [build.data.menus] : "the build has no menus",
    usable:    diningUsable,
    recovered: page => expect(station(page)).toBeVisible()
  },
  {
    page:      "dining",
    upstream:  "the day's menu",
    path:      "/dining/",
    paths:     dayFiles.length ? dayFiles : "the build has no menu of any day",
    usable:    diningUsable,
    recovered: page => expect(station(page)).toBeVisible(),
    guard:     "G-19"
  }
]

test.beforeEach(async ({ context }) => {
  if (menuDay)
    await skewClock(context, atClock(menuDay, "12:00") - Date.now())
})

for (const row of ROWS)
  test.describe(`${row.page}, with ${row.upstream} failing`, () => {
    for (const failure of FAILURES) {
      const known = failure.name === "no answer" ? row.stalled ?? row.known : row.known
      test(`${known ? `[${known}] ` : row.guard ? `[${row.guard}] ` : ""}answered with ${failure.name}, ${row.page} says what failed, stays usable, and recovers once ${row.upstream} ${row.upstream.endsWith("s") ? "are" : "is"} back, with no reload${failure.isSlow ? " @slow" : ""}`, async ({ page, fixture }) => {
        test.skip(typeof row.paths === "string", row.paths as string)
        test.fail(known !== undefined)
        const paths = row.paths as string[]
        for (const [path, json] of Object.entries(row.answers?.(menuDay ? atClock(menuDay, "12:00") : Date.now()) ?? {}))
          fixture.setJson(path, json)
        await failure.fail(fixture, paths)
        await open(page, fixture.origin, row.path)
        await page.evaluate(() => void ((window as unknown as { __mark?: boolean }).__mark = true)).catch(() => {})
        // Usable, and saying so, within a few seconds of asking, however long the upstream takes
        await row.usable(page)
        await expect(saidFailed(page).first(), `the page says ${row.upstream} couldn't load`).toBeVisible({ timeout: 5000 })
        await failure.mend(fixture, paths)
        await expect(saidFailed(page).first(), "the failure no longer said").toBeHidden({ timeout: 25_000 })
        await row.recovered(page)
        expect(await page.evaluate(() => (window as unknown as { __mark?: boolean }).__mark), "the same document, never reloaded").toBe(true)
      })
    }
  })

test.describe("every page, with its data late", () => {
  for (const [name, path, whole] of [
    ["the map", "/map/", mapUsable],
    ["dining", "/dining/", async (page: Page) => {
      await diningUsable(page)
      await expect(station(page)).toBeVisible()
    }]
  ] as const)
    test(`${name}, with every data file four seconds late, is whole once they come, saying nothing failed`, async ({ page, fixture }) => {
      await fixture.setDelay(4000)
      await open(page, fixture.origin, path)
      await expect(() => whole(page)).toPass({ timeout: 20_000 })
      // Late past the page's patience (PATIENCE_MS, 3 s), a file is said not loaded yet till it comes, and over the
      // fixture's HTTP/1.1 the browser asks six at a time, each answered four seconds on, so the last come well after
      await expect(saidFailed(page)).toHaveCount(0, { timeout: 30_000 })
    })
})

test.describe("You's Send code, with the Worker's sendCode failing", () => {
  test.use({ hasWorker: true })

  const CELLS: { name: string, fail: (fixture: Fixture) => Promise<unknown>, mend: (fixture: Fixture) => Promise<unknown>, known: string }[] = [
    { name: "500", fail: fixture => fixture.setStatus("/api/sendCode", 500), mend: fixture => fixture.clearStatus("/api/sendCode"), known: "LOAD-03" },
    { name: "429", fail: fixture => fixture.setStatus("/api/sendCode", 429), mend: fixture => fixture.clearStatus("/api/sendCode"), known: "LOAD-03" },
    { name: "a captive portal's page", fail: async fixture => fixture.setPortal("/api/sendCode", PORTAL), mend: async fixture => fixture.setPortal("/api/sendCode"), known: "LOAD-02" },
    { name: "no answer", fail: async fixture => fixture.setStall("/api/sendCode"), mend: async fixture => fixture.setStall("/api/sendCode", false), known: "LOAD-04" }
  ]

  for (const cell of CELLS)
    test(`[${cell.known}] answered with ${cell.name}, Send code claims nothing sent, says so in a sentence a person can act on, is usable again within 20 s, and sends once the Worker's back`, async ({ page, fixture }) => {
      await open(page, fixture.origin, "/map/you")
      await expect(you(page).email).toBeVisible()
      await cell.fail(fixture)
      await you(page).email.fill(anAddress())
      await you(page).sendCode.click()
      // Given up on, the control usable again, with nothing claimed sent
      await expect(you(page).sendCode, "Send code, usable again").toBeEnabled({ timeout: 20_000 })
      await expect(you(page).code, "no code asked for, as none was sent").toBeHidden()
      const said = sheet(page).panel.getByText(FAILED).filter({ visible: true }).first()
      await expect(said, "a sentence saying it couldn't be sent").toBeVisible()
      expect(await said.textContent(), "words for a person, not the procedure's name and status").not.toMatch(/answered \d{3}|sendCode|Internal Server Error/)
      await cell.mend(fixture)
      await you(page).sendCode.click()
      await expect(you(page).code).toBeVisible({ timeout: 15_000 })
    })
})

test.describe("an answer of our own with an item missing a field", () => {
  test("[LOAD-10] laundry in the sheet, with one room's counts missing its dryers, shows the other rooms' counts and throws nothing", async ({ page, fixture }) => {
    const errors: Error[] = []
    page.on("pageerror", error => errors.push(error))
    const counts = { total: 4, free: 2, done: 0, out: 0 }
    const [odd, ...rest] = ROOMS
    fixture.setJson("/api/laundry/rooms", {
      at:    Date.now(),
      rooms: Object.fromEntries([[odd.id, { washer: counts, at: Date.now() }], ...rest.map(room => [room.id, { washer: counts, dryer: counts, at: Date.now() }])])
    })
    await open(page, fixture.origin, "/map/laundry")
    await expect(sheet(page).heading).toHaveText("Laundry")
    // As read, not by its text content, which holds every plural's forms (bruh-plural's slots)
    await expect.poll(() => sheet(page).panel.locator(".view-facts").innerText(), { message: "every fitting room's counts, summed", timeout: 10_000 }).toMatch(/washers? and \d+ dryers? free/)
    expect(errors.map(({ message }) => message)).toEqual([])
  })
})
