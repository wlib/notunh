// Your things on two of your browsers at once, against the Worker's app: every kind kept for you (SYNCED in
// src/shared/sync.mts, each key of which is said below to be one of the kinds here, or why it has no row of its own,
// so a key added there fails here till it's said) by every way two browsers can be yours: two tabs of one, two
// devices linked by a device's code, and those two with one offline while the other writes, then back; and two
// devices verified with one address, which share nothing, as no address joins anyone (docs/social.md). What one
// writes the other shows, and neither loses what it wrote: of a list, both items; of a setting, the later. Reminders
// are the phone's alone (docs/storage.md): a tab of its browser shows one, and another device never does. And G-07,
// the later of two writes winning whatever the writers' clocks say.
//
// Each device loads once, then goes about the app with no load, as a throwaway WebKit context forgets your things
// between loads; in WebKit the first device is a persistent one, as its second tab is a second load. Data is routed,
// so service workers are blocked, but for reminders, whose pushes go through one

import type { BrowserContext, BrowserContextOptions, Locator, Page, Route } from "@playwright/test"
import { type Fixture, type Worker, open, stubReminders, synced } from "../fixture.mts"
import { expect, keptThings, phone, show, skewClock, test } from "../support/contexts.mts"
import { directions, sheet, thing, you } from "../support/app.mts"
import { routeEvents, terms, things } from "../support/data.mts"
import { type Key, SYNCED } from "../../../src/shared/sync.mts"
import { codeOf } from "../../../src/courses/course.mts"
import { urlOf } from "../../../src/map/link.mts"
import type { Event } from "../../../src/social/event.mts"
import { localDay } from "../../../src/shared/time.mts"
import { type Someone, someone, workerNow } from "../flows/pin.support.mts"
import { anAddress, keptOf, link, verify } from "../flows/sync.support.mts"

test.use({ ...phone, hasWorker: true })

//#region The kinds of things kept for you

/** A kind of thing kept for you: where each of two writes is made and how, and where it's shown, in the app */
type Kind = {
  name:    string,
  /** The key it's kept under, none for a reminder, kept apart (src/reminders/browser/store.mts) */
  key?:    Key,
  /** Whether two writes are both kept, as a list's items are, or the later alone, as a setting is */
  isList:  boolean,
  /** The page the nth write is made on, and what's there once it's ready to be written on */
  at:      (n: number) => string,
  ready:   (page: Page) => Locator,
  write:   (page: Page, n: number) => Promise<void>,
  /** Goes from where it's written to where it's shown, in the app */
  toShown: (page: Page) => Promise<void>,
  /** The nth write, as it's shown */
  shown:   (page: Page, n: number) => Locator,
  /** Why the build can't have it, if it can't */
  lacks?:  string
}

/** Back to the map's home, from a page opened cold */
const home = async (page: Page) => {
  await sheet(page).back.click()
  await expect(you(page).open).toBeVisible()
}

/** You, from a page opened cold */
const toYou = async (page: Page) => {
  await home(page)
  await you(page).open.click()
  await expect(sheet(page).heading).toHaveText("You")
}

const sections = terms.filter(({ to }) => to >= localDay(Date.now())).flatMap(({ sections }) => sections).slice(0, 2)
const places   = [things.place.ordinary, things.place.odd].filter(place => place !== undefined)

/** Two events of UNH's calendar to come, each at a place of the build's */
const events = places.map(({ name }, i): Event => ({ id: `25live:200000${i}`, title: `Open house ${i + 1}`, start: 0, end: 0, place: name, where: "Lobby", source: "25live", url: "https://example.org/open-house" }))

const permit = (page: Page) =>
  page.getByLabel("Permit", { exact: true })

const KINDS: Kind[] = [
  {
    name:    "a section saved",
    key:     "courses-saved",
    isList:  true,
    at:      () => "/map/you",
    ready:   page => page.getByLabel("Add courses"),
    write:   async (page, n) => {
      await page.getByLabel("Add courses").fill(sections[n].crn)
      await page.getByRole("button", { name: "Save", exact: true }).click()
      await expect(page.getByRole("list", { name: "Saved sections" }).getByRole("listitem").filter({ hasText: codeOf(sections[n]) })).toBeVisible()
    },
    toShown: async () => {},
    shown:   (page, n) => page.getByRole("list", { name: "Saved sections" }).getByRole("listitem").filter({ hasText: codeOf(sections[n]) }),
    lacks:   sections.length < 2 ? "the build has no two sections of terms not over" : undefined
  },
  {
    name:    "an event saved, kept with the activities followed",
    key:     "events-saved",
    isList:  true,
    at:      n => urlOf({ kind: "event", id: events[n].id }),
    ready:   page => thing(page).save,
    write:   async (page, n) => {
      await expect(sheet(page).heading).toHaveText(events[n].title)
      await thing(page).save.click()
      await expect(thing(page).save).toHaveAttribute("aria-pressed", "true")
    },
    toShown: toYou,
    shown:   (page, n) => sheet(page).panel.getByRole("listitem").filter({ hasText: events[n].title }),
    lacks:   places.length < 2 ? "the build has no two buildings" : undefined
  },
  {
    name:    "a trip saved, a place to be at by a time",
    key:     "map-goals",
    isList:  true,
    at:      () => "/map/",
    ready:   page => directions(page).open,
    write:   async (page, n) => {
      const { open: toDirections, to, option, arriveBy } = directions(page)
      await toDirections.click()
      await to.fill(places[n].name)
      await option(places[n].name).first().click()
      await arriveBy.click()
      await page.getByRole("button", { name: "Save trip" }).click()
      await expect(page.getByRole("button", { name: "Save trip" })).toHaveCount(0)
    },
    toShown: home,
    shown:   (page, n) => sheet(page).panel.getByRole("button").filter({ hasText: "Saved trip" }).filter({ hasText: places[n].name }),
    lacks:   places.length < 2 ? "the build has no two buildings" : undefined
  },
  {
    name:    "a setting, your parking permit",
    key:     "parking-permit",
    isList:  false,
    at:      () => "/map/parking",
    ready:   page => permit(page).locator("option").nth(2),
    write:   (page, n) => choose(page, n),
    toShown: async () => {},
    // A permit as its select has it, the nth after None, which a page shows without opening the fields
    shown:   (page, n) => permit(page).locator(`option:nth-child(${n + 2}):checked`)
  },
  {
    name:    "a reminder",
    isList:  true,
    at:      n => urlOf({ kind: "place", name: places[n].name }),
    ready:   page => thing(page).remind,
    write:   async page => {
      await expect(sheet(page).panel).toContainText(/min walk/)
      await thing(page).remind.click()
      await page.getByRole("dialog", { name: "Remind me" }).getByRole("button", { name: /^Remind me at / }).click()
      await expect(page.getByRole("dialog", { name: "Remind me" })).toBeHidden()
    },
    toShown: toYou,
    shown:   (page, n) => you(page).list("Reminders").getByRole("listitem").filter({ hasText: places[n].name }),
    lacks:   places.length < 2 ? "the build has no two buildings" : undefined
  }
]

/** Each key kept for you: the kind it is here, or why it has no row of its own */
const ROWS: Record<Key, string> = {
  "courses-saved":     "a section saved",
  "events-saved":      "an event saved, kept with the activities followed",
  "map-goals":         "a trip saved, a place to be at by a time",
  "parking-permit":    "a setting, your parking permit",
  "class-standing":    "a setting as the permit is, one value replaced whole (tests/shared/held.mts), merged as it is",
  "dining-hall":       "a setting as the permit is, written on /dining/, merged as it is",
  "dining-diets":      "a list as a section saved is, written on /dining/, merged as it is (tests/shared/sync.test.mts, by every list key)",
  "dining-avoid":      "a list as a section saved is, written on /dining/, merged as it is (tests/shared/sync.test.mts, by every list key)",
  "laundry-favorites": "a list as a section saved is, starred on /laundry/, merged as it is (tests/shared/sync.test.mts, by every list key)",
  "calendar-feed":     "your feed's address, made on one linked device and offered on the other (flows/cal.browser.mts)"
}

test("every key kept for you is a kind of thing here, or said to be kept as one is", () => {
  expect(Object.keys(ROWS).toSorted()).toEqual([...SYNCED].toSorted())
  for (const { key, name } of KINDS)
    if (key)
      expect(ROWS[key]).toBe(name)
})

//#endregion

//#region Two browsers of yours

type Devices = { fixture: Fixture, worker: Worker, browserName: string, context: BrowserContext, persistentContext: BrowserContext, anotherContext: (options?: BrowserContextOptions) => Promise<BrowserContext> }

/** A device's first context, kept as a phone keeps its storage in WebKit, where it loads twice */
const firstOf = ({ browserName, context, persistentContext }: Pick<Devices, "browserName" | "context" | "persistentContext">) =>
  browserName === "webkit" ? persistentContext : context

/** A context's first page */
const pageOf = async (context: BrowserContext) =>
  context.pages()[0] ?? await context.newPage()

/** Opens where the nth write is made, with the events routed, once it's ready to be written on */
const opens = async (page: Page, origin: string, kind: Kind, n: number) => {
  await routeEvents(page, Date.now(), events)
  await open(page, origin, kind.at(n))
  await expect(kind.ready(page)).toBeAttached()
}

/** What a device's page shows of the two writes, once it's gone to where they're shown */
const showsOf = async (page: Page, kind: Kind) =>
  [await kind.shown(page, 0).count() > 0, await kind.shown(page, 1).count() > 0]

/** The keys a page has written and not yet heard the Worker take */
const unsent = async (page: Page) =>
  (await keptThings(page))?.unsent ?? []

/** Waits till what a page has of a key is what the Worker keeps for a person, and the page has heard it taken */
const agreed = (page: Page, who: Someone, key: Key) =>
  expect.poll(async () => !(await unsent(page)).includes(key) && JSON.stringify(await keptOf(who, key)) === JSON.stringify(await synced(page, key))).toBe(true)

/** Two devices, each someone's, given what makes them one person or not, and a page of each */
const twoDevices = async (devices: Devices, join: (first: Someone, second: Someone) => Promise<unknown>) => {
  const [first, second] = [someone(devices.fixture.origin), someone(devices.fixture.origin)]
  await join(first, second)
  const [a, b] = [firstOf(devices), await devices.anotherContext()]
  await first.uses(a)
  await second.uses(b)
  return { first, second, a: await pageOf(a), b: await pageOf(b) }
}

/** Two devices' writes, the second's once it's loaded what's kept for its person, so it writes from that */
const writtenApart = async (devices: Devices, kind: Kind, { first, second, a, b }: Awaited<ReturnType<typeof twoDevices>>) => {
  await opens(a, devices.fixture.origin, kind, 0)
  await kind.write(a, 0)
  await agreed(a, first, kind.key!)
  await opens(b, devices.fixture.origin, kind, 1)
  await agreed(b, second, kind.key!)
  await kind.write(b, 1)
  await agreed(b, second, kind.key!)
  // The first, come back to, hears the second's
  await show(a)
  await kind.toShown(a)
  await kind.toShown(b)
  return [a, b] as [Page, Page]
}

const linked = (first: Someone, second: Someone) =>
  link(second, first)

type Mode = {
  name:   string,
  /** The id of a known bug this way has for a kind, if any */
  bug?:   (kind: Kind) => string | undefined,
  /** Why a kind has no test this way, if it hasn't */
  skips:  (kind: Kind) => string | undefined,
  /** Each of two writes made on its own browser, then each browser gone to where they're shown; gives the two pages */
  run:    (kind: Kind, devices: Devices) => Promise<[Page, Page]>,
  /** What each of the two shows of the two writes, as it should */
  want:   (kind: Kind) => [boolean[], boolean[]]
}

/** What both show, where everything's shared: of a list both, of a setting the later */
const shared = (kind: Kind): [boolean[], boolean[]] =>
  kind.isList ? [[true, true], [true, true]] : [[false, true], [false, true]]

const MODES: Mode[] = [
  {
    name:  "two tabs of one browser",
    skips: () => undefined,
    run:   async (kind, devices) => {
      const context = firstOf(devices)
      if (!kind.key)
        await stubReminders(context)
      const [a, b] = [await pageOf(context), await context.newPage()]
      await opens(a, devices.fixture.origin, kind, 0)
      await kind.write(a, 0)
      await opens(b, devices.fixture.origin, kind, 1)
      await kind.write(b, 1)
      await kind.toShown(a)
      await kind.toShown(b)
      return [a, b]
    },
    want:  shared
  },
  {
    name:  "two devices linked by a device's code",
    skips: kind => kind.key ? undefined : "a reminder is kept on its phone alone, as the next row has it",
    run:   async (kind, devices) => writtenApart(devices, kind, await twoDevices(devices, linked)),
    want:  shared
  },
  {
    name:  "two devices linked by a device's code, the first with a reminder, which the second never has",
    skips: kind => kind.key ? "only a reminder is kept on its phone alone" : undefined,
    run:   async (kind, devices) => {
      const { a, b } = await twoDevices(devices, linked)
      await stubReminders(a.context())
      await stubReminders(b.context())
      await opens(a, devices.fixture.origin, kind, 0)
      await kind.write(a, 0)
      await open(b, devices.fixture.origin, "/map/you")
      await expect(sheet(b).heading).toHaveText("You")
      await show(a)
      await kind.toShown(a)
      return [a, b]
    },
    want:  () => [[true, false], [false, false]]
  },
  {
    name:  "two devices verified with one address, which share nothing",
    skips: kind => kind.key ? undefined : "a reminder is kept on its phone alone, as a linked device's row has it",
    run:   async (kind, devices) => {
      const address = anAddress()
      return writtenApart(devices, kind, await twoDevices(devices, async (first, second) => {
        await verify(devices.worker, first, address)
        await verify(devices.worker, second, address)
      }))
    },
    want:  () => [[true, false], [false, true]]
  },
  {
    name:  "two devices linked, the first offline while the second writes, then back",
    skips: kind => kind.key ? undefined : "a reminder set offline is G-61's (flows/rem.browser.mts)",
    run:   async (kind, devices) => {
      const { second, a, b } = await twoDevices(devices, linked)
      const unreachable = (route: Route) => route.abort("internetdisconnected")
      await opens(a, devices.fixture.origin, kind, 0)
      await a.context().route("**/api/**", unreachable)
      await a.context().setOffline(true)
      await kind.write(a, 0)
      await opens(b, devices.fixture.origin, kind, 1)
      await agreed(b, second, kind.key!)
      await kind.write(b, 1)
      await agreed(b, second, kind.key!)
      await a.context().unroute("**/api/**", unreachable)
      await a.context().setOffline(false)
      await expect.poll(() => unsent(a)).toEqual([])
      // The second, come back to, hears what the first sent once it was back
      await show(b)
      await kind.toShown(a)
      await kind.toShown(b)
      return [a, b]
    },
    want:  shared
  }
]

for (const kind of KINDS)
  test.describe(kind.name, () => {
    // A reminder's pushes go through a service worker; everything else is routed, which one in control would hide
    test.use(kind.key ? { serviceWorkers: "block" } : {})

    for (const mode of MODES) {
      const bug = mode.bug?.(kind)
      test(`${bug ? `[${bug}] ` : ""}${mode.name}: what each writes, the other shows as it should, and neither loses what it wrote`, async ({ fixture, worker, browserName, context, persistentContext, anotherContext }) => {
        test.skip(kind.lacks !== undefined, kind.lacks)
        test.skip(!kind.key && browserName !== "chromium", "Pushes are stubbed through Chromium's PushManager")
        const skipped = mode.skips(kind)
        test.skip(skipped !== undefined, skipped)
        test.fail(bug !== undefined, bug)
        const [a, b] = await mode.run(kind, { fixture, worker: worker!, browserName, context, persistentContext, anotherContext })
        const [wantA, wantB] = mode.want(kind)
        await expect.poll(() => showsOf(a, kind)).toEqual(wantA)
        await expect.poll(() => showsOf(b, kind)).toEqual(wantB)
      })
    }
  })

//#endregion

//#region Clocks

/** A permit chosen on a device's parking page, the nth after None, once it's loaded */
const choose = async (page: Page, n: number) => {
  await expect(permit(page)).toBeAttached()
  // The fields are folded under what they're set to, and Change
  if (!await permit(page).isVisible())
    await page.getByText("Change", { exact: true }).click()
  await permit(page).selectOption({ index: n + 1 })
}

test.describe("clocks", () => {
  test.use({ serviceWorkers: "block" })

  for (const [ahead, of] of [[-10 * 60_000, "ten minutes slow"], [10 * 60_000, "ten minutes fast"], [24 * 3_600_000, "a day ahead"]] as const)
    test(`[G-07] of two linked devices, one ${of}, the later write wins on both, whichever wrote it`, async ({ fixture, browserName, context, persistentContext, anotherContext }) => {
      const [first, second] = [someone(fixture.origin), someone(fixture.origin)]
      await linked(first, second)
      const right = firstOf({ browserName, context, persistentContext })
      const skewed = await anotherContext()
      const now = await workerNow(fixture.origin)
      await skewClock(right, now - Date.now())
      await skewClock(skewed, now - Date.now() + ahead)
      await first.uses(right)
      await second.uses(skewed)
      // The skewed device writes after the right one where it's slow, and before it where it's ahead
      const [earlier, later] = ahead < 0 ? [[right, first], [skewed, second]] as const : [[skewed, second], [right, first]] as const
      const [early, late] = [await pageOf(earlier[0]), await pageOf(later[0])]
      await open(early, fixture.origin, "/map/parking")
      await choose(early, 0)
      await agreed(early, earlier[1], "parking-permit")
      await open(late, fixture.origin, "/map/parking")
      await agreed(late, later[1], "parking-permit")
      const heard = JSON.stringify(await synced(late, "parking-permit"))
      await choose(late, 1)
      const chosen = await permit(late).inputValue()
      // Kept before it's asked whether the Worker agrees, as until then the two still agree on the choice before
      await expect.poll(async () => JSON.stringify(await synced(late, "parking-permit"))).not.toBe(heard)
      await agreed(late, later[1], "parking-permit")
      await show(early)
      await expect(permit(early)).toHaveValue(chosen)
      await expect(permit(late)).toHaveValue(chosen)
    })
})

//#endregion
