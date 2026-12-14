import { test, expect, vi } from "vitest"
import fc from "fast-check"
import { type Page, fieldOf, fromField, isSameView, pageOf, segmentOf, urlOf } from "../../src/map/link.mts"
import { createPage } from "../../src/map/state/page.mts"
import type { Purpose, Stay } from "../../src/parking/model.mts"
import { sectionUrl } from "../../src/courses/course.mts"
import { addDays, atClock } from "../../src/shared/time.mts"

// A day in term, from which the minutes here range a year either way
const TODAY = "2026-10-07"

/**
 * A name as places, rooms and ids have them, any text a page could be of: unicode, slashes, plus signs, percent signs,
 * colons and question marks included, never only dots, which a URL takes for its own
 */
const aText = fc.oneof(fc.string({ minLength: 1, unit: "grapheme" }), fc.string({ minLength: 1 }), fc.constantFrom("N/A", "Café 1+1", "50% off?", "a#b", "Ham Smith & Co.", "名前", "x:y"))
  .filter(text => text.trim() === text && !/^\.+$/.test(text))
/** An instant on a whole minute of Durham's clock within a year either way, one a field writes back as itself */
const aMinute = fc.tuple(fc.integer({ min: -365, max: 365 }), fc.integer({ min: 0, max: 1439 }))
  .map(([days, minute]) => atClock(addDays(TODAY, days), `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`))
  .filter(at => fromField(fieldOf(at)) === at)
const aStay: fc.Arbitrary<Stay> = fc.tuple(aMinute, fc.integer({ min: 1, max: 72 * 60 }))
  .map(([from, minutes]) => ({ from, to: from + minutes * 60_000 }))
  .filter(({ to }) => fromField(fieldOf(to)) === to)
const parking = { stay: fc.option(aStay, { nil: undefined }), purpose: fc.constantFrom<Purpose | undefined>(undefined, "class", "errand", "event", "visit") }
const withoutNone = <T extends object>(page: T) =>
  Object.fromEntries(Object.entries(page).filter(([, value]) => value !== undefined)) as T
const aPage: fc.Arbitrary<Page> = fc.oneof(
  fc.record({ kind: fc.constant("section" as const), term: fc.constantFrom("202610", "202630", "202650"), crn: fc.stringMatching(/^\d{5}$/) }),
  fc.record({ kind: fc.constantFrom("person" as const, "event" as const), id: aText }),
  fc.record({ kind: fc.constant("room" as const), where: aText }),
  fc.record({ kind: fc.constant("course" as const), code: aText }),
  fc.record({ kind: fc.constant("place" as const), name: aText }),
  fc.record({ kind: fc.constant("parking" as const), place: fc.option(aText, { nil: undefined }), ...parking }).map(withoutNone),
  fc.record({ kind: fc.constant("area" as const), id: aText, ...parking }).map(withoutNone),
  fc.record({ kind: fc.constant("sports" as const) }),
  fc.record({ kind: fc.constant("week" as const), day: fc.option(fc.integer({ min: -365, max: 365 }).map(days => addDays(TODAY, days)), { nil: undefined }) }).map(withoutNone),
  fc.record({ kind: fc.constantFrom("stop" as const, "bus" as const, "edit" as const), id: aText }),
  fc.record({ kind: fc.constant("new" as const), place: fc.option(aText, { nil: undefined }) }).map(withoutNone),
  fc.record({ kind: fc.constant("program" as const), slug: fc.option(aText, { nil: undefined }), course: fc.option(aText, { nil: undefined }) }).map(withoutNone),
  fc.constant({ kind: "directions" } as const),
  fc.record({ kind: fc.constantFrom("you" as const, "buses" as const, "phones" as const) })
)

/** The page a link opens, as a browser reads it */
const opened = (url: string) => {
  const { pathname, search } = new URL(url, "https://notunh.app")
  return pageOf(pathname, search)
}

test("every page's link is a path that opens that page again, and the map's opens none", () => {
  fc.assert(fc.property(aPage, page => {
    const url = urlOf(page)
    expect(url).toMatch(/^\/map\/[a-z]+(\/[^/?#]+){0,2}(\?|$)/)
    expect(opened(url)).toEqual(page)
  }))
  expect(urlOf()).toBe("/map/")
  expect(opened("/map/")).toBeUndefined()
  expect(urlOf({ kind: "you" })).toBe("/map/you")
  expect(urlOf({ kind: "new" })).toBe("/map/new")
  expect(opened("/map/directions")).toEqual({ kind: "directions" })
  expect(opened("/map/new/Kingsbury+Hall")).toEqual({ kind: "new", place: "Kingsbury Hall" })
  expect(urlOf({ kind: "room", where: "Kingsbury N/A 1+1" })).toBe("/map/room/Kingsbury+N%2FA+1%2B1")
})

test("a section's link reads as its term and CRN, and what isn't a page is none", () => {
  expect(urlOf({ kind: "section", term: "202610", crn: "12496" })).toBe("/map/section/202610/12496")
  expect(urlOf({ kind: "room", where: "Kingsbury N343" })).toBe("/map/room/Kingsbury+N343")
  expect(urlOf({ kind: "event", id: "25live:1" })).toBe("/map/event/25live:1")
  for (const url of ["/map/section/12496", "/map/section/202610/12496/x", "/map/place", "/map/place/a/b", "/map/nowhere/x", "/map/place/%E0%A4%A", "/map/you/x", "/dining/place/x", "/map/?to=laundry/stoke-hall-g05"])
    expect(opened(url), url).toBeUndefined()
})

test("parking's links carry the stay on Durham's clock and what it's for, never ?to=, and drop either where it makes no sense", () => {
  const day = addDays(TODAY, 1)
  const stay = { from: atClock(day, "06:30"), to: atClock(day, "08:30") }
  expect(urlOf({ kind: "parking", place: "Kingsbury Hall", stay, purpose: "class" })).toBe(`/map/parking/Kingsbury+Hall?arrive=${day}T06:30&leave=${day}T08:30&for=class`)
  expect(urlOf({ kind: "parking" })).toBe("/map/parking")
  expect(opened(`/map/area/B?arrive=${day}T08:30&leave=${day}T06:30&for=nap`)).toEqual({ kind: "area", id: "B" })
  expect(opened("/map/area/B?arrive=yesterday&leave=today")).toEqual({ kind: "area", id: "B" })
  expect(new URL(urlOf({ kind: "area", id: "B", stay }), "https://notunh.app").searchParams.has("to")).toBe(false)
  expect(urlOf({ kind: "program", slug: "computer-science-minor", course: "CS 518" })).toBe("/map/program/computer-science-minor?course=CS+518")
})

test("the week's link carries the day it opens at, and drops one that isn't a day", () => {
  expect(urlOf({ kind: "week", day: "2026-12-02" })).toBe("/map/week?day=2026-12-02")
  expect(urlOf({ kind: "week" })).toBe("/map/week")
  for (const url of ["/map/week?day=tomorrow", "/map/week?day=2026-13-40", "/map/week?day="])
    expect(opened(url), url).toEqual({ kind: "week" })
  expect(opened("/map/week/2026-12-02")).toBeUndefined()
})

/** The kinds of page with something that changes in place: parking's stay and purpose, a program's course in focus, and the week's day */
const IN_PLACE = ["parking", "area", "program", "week"]

test("a page is the same view whatever parking's fields ask it for or a program's course in focus, and another place, area or program is another", () =>
  fc.assert(fc.property(aPage, aPage, (a, b) => {
    expect(isSameView(a, a)).toBe(true)
    if (a.kind === "parking" || a.kind === "area")
      expect(isSameView(a, { ...a, stay: undefined, purpose: "errand" })).toBe(true)
    if (a.kind === "program")
      expect(isSameView(a, { ...a, course: "CS 518" })).toBe(true)
    if (a.kind === "week")
      expect(isSameView(a, { kind: "week", day: addDays(TODAY, 3) })).toBe(true)
    // Two pages of a kind that changes in place may be one view in different states, but any other pair whose links
    // differ are two views
    if (urlOf(a) !== urlOf(b) && !(a.kind === b.kind && IN_PLACE.includes(a.kind)))
      expect(isSameView(a, b)).toBe(false)
    expect(isSameView(a, undefined)).toBe(false)
  }))
)

test("the links the courses make for themselves, below the map, open the pages the map makes them as", () =>
  fc.assert(fc.property(fc.stringMatching(/^\d{4}[1357]0$/), fc.stringMatching(/^\d{5}$/), (term, crn) => {
    expect(sectionUrl(term, crn)).toBe(urlOf({ kind: "section", term, crn }))
  }))
)

/**
 * The browser's history for one visit, as the page sees it: its entries, the one it's at, and Back and Forward, which
 * say so to popstate's listener as they arrive
 */
const historyOf = () => {
  const entries: { state: unknown, url: string }[] = [{ state: null, url: "/map/" }]
  let at = 0
  let popped = () => {}
  const arrive = (to: number) => {
    at = to
    const { pathname, search } = new URL(entries[at].url, "https://notunh.app")
    vi.stubGlobal("location", { pathname, search })
    popped()
  }
  vi.stubGlobal("location", { pathname: "/map/", search: "" })
  vi.stubGlobal("addEventListener", (type: string, listener: () => void) => type === "popstate" && (popped = listener))
  vi.stubGlobal("history", {
    get state() { return entries[at].state },
    pushState: (state: unknown, _: string, url: string) => {
      entries.splice(at + 1, Infinity, { state, url })
      arrive(at + 1)
    },
    replaceState: (state: unknown, _: string, url = entries[at].url) => entries[at] = { state, url },
    back: () => at > 0 && arrive(at - 1),
    forward: () => at < entries.length - 1 && arrive(at + 1)
  })
  return { canGoBack: () => at > 0, canGoForward: () => at < entries.length - 1, forward: () => history.forward() }
}

type Step =
  | { kind: "open", page: Page }
  | { kind: "scroll", top: number }
  | { kind: "back" | "browser back" | "forward" }

const aStep: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("open" as const), page: aPage }),
  fc.record({ kind: fc.constant("scroll" as const), top: fc.integer({ min: 0, max: 5000 }) }),
  fc.record({ kind: fc.constantFrom("back" as const, "browser back" as const, "forward" as const) })
)

test("a page opened starts at its top, and one Back or Forward returns to is scrolled where it was left", () =>
  fc.assert(fc.property(fc.array(aStep, { maxLength: 40 }), steps => {
    const browser = historyOf()
    const pages = createPage()
    // Where each entry was left, by its place in the history, and where the one shown is
    const left: (number | undefined)[] = [undefined]
    let at = 0
    let scrolled = 0
    const arrive = (to: number) => {
      left[at] = scrolled
      at = to
      expect(pages.scrollTo.peek().top).toBe(left[at] ?? 0)
      scrolled = pages.scrollTo.peek().top
      pages.scrolled.value = scrolled
    }
    for (const step of steps) {
      if (step.kind === "open") {
        pages.go(step.page)
        left.splice(at + 1, Infinity, undefined)
        arrive(at + 1)
      }
      else if (step.kind === "scroll")
        pages.scrolled.value = scrolled = step.top
      else if (step.kind === "forward") {
        if (browser.canGoForward()) {
          browser.forward()
          arrive(at + 1)
        }
      }
      else if (browser.canGoBack()) {
        if (step.kind === "back")
          pages.back()
        else
          history.back()
        arrive(at - 1)
      }
      // Back from the page a visit opened at goes to the map, at its top
      else if (step.kind === "back") {
        pages.back()
        expect(pages.scrollTo.peek().top).toBe(0)
        pages.scrolled.value = scrolled = 0
      }
    }
    vi.unstubAllGlobals()
  }))
)

//#region Links written loosely, and what the history keeps

/** A page's link as its path and its query, which a loosely written path keeps */
const partsOf = (page: Page) => {
  const [path, query] = urlOf(page).split("?")
  return { path, query: query === undefined ? "" : `?${query}` }
}

test("a link with its spaces written %20, or all of it escaped, opens the same page as one with +", () =>
  fc.assert(fc.property(aPage, page => {
    const { path, query } = partsOf(page)
    expect(opened(path.replaceAll("+", "%20") + query)).toEqual(page)
    // Every character of a value escaped, as a cautious sharer's app writes them; a section's term and CRN are digits
    const [, , kind, ...values] = path.split("/")
    if (kind === "section")
      return
    const escaped = values.map(value => [...new TextEncoder().encode(decodeURIComponent(value.replaceAll("+", " ")))].map(byte => `%${byte.toString(16).padStart(2, "0").toUpperCase()}`).join(""))
    expect(opened(["/map", kind, ...escaped].join("/") + query)).toEqual(page)
  }))
)

test("a link keeps its value's case, so a place and a room are named as they were, and a link to nothing is the map's", () =>
  fc.assert(fc.property(aText, name => {
    expect(opened(urlOf({ kind: "place", name }))).toEqual({ kind: "place", name })
    expect(opened(urlOf({ kind: "room", where: name.toUpperCase() }))).toEqual({ kind: "room", where: name.toUpperCase() })
    expect(opened(`/map/${segmentOf(name)}`)?.kind).not.toBe("place")
  }))
)

test("[MAP-16] a link with a trailing slash opens the page it would without one", () =>
  fc.assert(fc.property(aPage, page => {
    const { path, query } = partsOf(page)
    expect(opened(`${path}/${query}`)).toEqual(page)
  }))
)

test("[MAP-16] a link whose kind is capitalised opens the page it would in lowercase", () =>
  fc.assert(fc.property(aPage, fc.boolean(), (page, isAll) => {
    const { path, query } = partsOf(page)
    const cased = path.replace(/^\/map\/([a-z]+)/, (_, kind: string) => `/map/${isAll ? kind.toUpperCase() : kind[0].toUpperCase() + kind.slice(1)}`)
    expect(opened(cased + query)).toEqual(page)
  }))
)

test("[MAP-05] a page's scroll is kept with its entry in the history, so Back after a reload returns to where it was left", () =>
  fc.assert(fc.property(aPage, aPage, fc.integer({ min: 1, max: 5000 }), (first, second, top) => {
    historyOf()
    const before = createPage()
    before.go(first)
    before.scrolled.value = top
    before.go(second)
    // A reload: the same history, read by a page made anew, with nothing of the old one's memory
    const after = createPage()
    expect(after.page.peek()).toEqual(second)
    history.back()
    expect(after.page.peek()).toEqual(first)
    expect(after.scrollTo.peek().top).toBe(top)
    vi.unstubAllGlobals()
  }))
)

// The sheet scrolls each time `scrollTo` is set (src/map/index.tsx), so a page told to scroll is one whose `scrollTo`
// is another object than before, whatever its top
test("a page changed in place keeps its scroll where only what it's asked for changed, as parking's stay", () => {
  historyOf()
  const pages = createPage()
  pages.go({ kind: "parking", place: "Kingsbury Hall" })
  const opened = pages.scrollTo.peek()
  pages.scrolled.value = 300
  pages.amend({ kind: "parking", place: "Kingsbury Hall", purpose: "class" })
  expect(pages.scrollTo.peek()).toBe(opened)
  vi.unstubAllGlobals()
})

test("[MAP-11] another page put in a page's place, as the event a form posted, opens at its top", () =>
  fc.assert(fc.property(aText, fc.integer({ min: 1, max: 5000 }), (id, top) => {
    historyOf()
    const pages = createPage()
    pages.go({ kind: "new" })
    const form = pages.scrollTo.peek()
    pages.scrolled.value = top
    pages.amend({ kind: "event", id })
    expect(pages.page.peek()).toEqual({ kind: "event", id })
    expect(pages.scrollTo.peek().top).toBe(0)
    // Told to scroll again, for the event, as it was for the form
    expect(pages.scrollTo.peek()).not.toBe(form)
    vi.unstubAllGlobals()
  }))
)

test("Back from a page a search's result opened says Search, and keeps what was typed", () =>
  fc.assert(fc.property(aText, aPage, (typed, page) => {
    historyOf()
    const pages = createPage()
    pages.searching.value = typed
    pages.go(page)
    expect(pages.backTo.peek()).toBe("Search")
    pages.back()
    expect(pages.resumed.peek()).toBe(typed)
    expect(pages.page.peek()).toBeUndefined()
    vi.unstubAllGlobals()
  }))
)

test("[MAP-14] Back from a page opened from a page that search found says that page's name, not Search", () =>
  fc.assert(fc.property(aText, aText, (typed, name) => {
    historyOf()
    const pages = createPage()
    // The search stays as typed under the page its result opened (src/map/ui/Search.tsx)
    pages.searching.value = typed
    pages.go({ kind: "place", name })
    pages.name.value = name
    pages.go({ kind: "directions" })
    expect(pages.backTo.peek()).toBe(name)
    vi.unstubAllGlobals()
  }))
)

//#endregion

test("Directions' own link is read back as Directions, and anything under it is no page", () => {
  expect(opened(urlOf({ kind: "directions" }))).toEqual({ kind: "directions" })
  expect(urlOf({ kind: "directions" })).toBe("/map/directions")
  expect(pageOf("/map/directions/somewhere")).toBeUndefined()
})

/** Where a trip goes: a place by its name, or a dropped pin by where it is, to five places as a link would carry it */
const destination = fc.oneof(
  fc.constantFrom("Kingsbury Hall", "Holloway Commons", "Paul College", "AGR ( Alpha Gamma Rho)", "Main Street @ Thompson Hall"),
  fc.tuple(fc.integer({ min: -7_100_000, max: -7_080_000 }), fc.integer({ min: 4_310_000, max: 4_320_000 })).map(([lon, lat]) => `${lat / 1e5},${lon / 1e5}`)
)

test("[TRIP-10] a shared trip preserves the destination and its departure or arrival constraint", () =>
  fc.assert(fc.property(destination, aMinute, (to, ms) => {
    const time = ms / 1000
    for (const timing of [{}, { by: time }, { at: time }]) {
      const page = { kind: "directions", to, ...timing } as const
      expect(opened(urlOf(page))).toEqual(page)
    }
  }))
)
