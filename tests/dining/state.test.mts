// The dining page's state (src/dining/state.mts) and the map's of the halls (src/map/state/campus.mts), each loaded
// afresh in a fake page at a generated moment of a generated week: one hall, its hours the same every day, its menus
// on some of the days around today, each day's file saying which day's it is. What a hall is said to be doing must
// hold for any such week: open only on a day with a menu, the meal shown the one being served or the next to come

import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { r } from "bruh/reactive"
import type { Meal, MenusIndex, Span } from "../../src/dining/menus.mts"
import { type Day, addDays, atClock } from "../../src/shared/time.mts"
import { fakePage, leavePage } from "../shell/page.mts"

// Each run loads the page's state afresh, which is slower than the pure properties
fc.configureGlobal({ numRuns: 25 })

afterEach(leavePage)

const HALL = "hall"
const MEALS = ["breakfast", "brunch", "lunch", "dinner"]

/** A Monday, from which any day of a few weeks is drawn, a clock change among them */
const MONDAY: Day = "2026-10-19"
const aDay = fc.integer({ min: 0, max: 27 }).map(offset => addDays(MONDAY, offset))

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`

/** Some of the meals, in the order of a day, at least `min` of them */
const someOf = (meals: string[], min = 1) =>
  fc.subarray(meals, { minLength: min })

/** A day's file: each meal with one station, named for the day and the meal, so a meal shown says which day's it is */
const mealsOf = (day: Day, meals: string[]): Meal[] =>
  meals.map(meal => ({ meal, stations: [{ name: `${day} ${meal}`, foods: [] }] }))

/** The index of one hall open the same span every day, with menus on the days given */
const indexOf = (span: Span, menus: Record<Day, string[]>): MenusIndex => ({
  fetched:  0,
  halls:    [{ id: HALL, name: "Hall" }],
  hours:    { [HALL]: { week: Array.from({ length: 7 }, (): Span[] => [span]) } },
  diets:    [],
  contains: [],
  days:     { [HALL]: Object.fromEntries(Object.entries(menus).map(([day, meals]) => [day, { file: day, meals }])) },
  search:   "search",
  files:    []
})

/** A fake page at a moment whose files are an index's: the index itself, and each day's meals */
const pageAt = (at: number, index: MenusIndex) => {
  const page = fakePage({ at, data: { menus: "/src/dining/menus.json" } })
  vi.stubGlobal("location", { reload: page.reload, pathname: "/dining/", search: "" })
  vi.stubGlobal("navigator", { locks: page.locks, onLine: true })
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async (url: string) => {
    const [, day] = url.match(/\/data\/dining\/(.+)\.json$/) ?? []
    return (
      url.includes("menus.json") ? Response.json(index) :
      day in index.days[HALL]    ? Response.json(mealsOf(day, index.days[HALL][day].meals)) :
                                   new Response("", { status: 404 })
    )
  })
}

/** The dining page's state, loaded at a moment with an index, its day's menu asked for, as showing it does, and read */
const dining = async (at: number, index: MenusIndex) => {
  pageAt(at, index)
  const state = await import("../../src/dining/state.mts")
  void state.menu.value
  await vi.advanceTimersByTimeAsync(0)
  return state
}

/** The map's state of the halls, loaded at a moment with an index, its meals asked for and read */
const campus = async (at: number, index: MenusIndex) => {
  pageAt(at, index)
  const { createCampus } = await import("../../src/map/state/campus.mts")
  const state = createCampus({ menus: r(index), buildings: r([]), now: r(at / 1000) })
  state.wantMeals()
  void state.hallsNow.value
  await vi.advanceTimersByTimeAsync(0)
  return state
}

/** The first station of a meal, which says the day and the meal it's of */
const said = (meal: Meal | undefined) =>
  meal?.stations[0].name

/** A hall's hours within a day, in quarter hours, opening before noon and closing from 6 PM on, not past 11:30 PM */
const aSpan: fc.Arbitrary<Span> = fc.tuple(fc.integer({ min: 24, max: 47 }), fc.integer({ min: 72, max: 94 })).map(([open, close]) => [open * 15, close * 15])

/** The days around a day that have menus, by how far off they are, with every meal on each */
const menusAround = (day: Day, offsets: number[]) =>
  Object.fromEntries(offsets.map(offset => [addDays(day, offset), ["breakfast", "lunch", "dinner"]]))

test("[DINE-01] on a day with no menu, the dining page doesn't say a hall is open, whatever its usual hours", async () => {
  await fc.assert(fc.asyncProperty(aDay, aSpan, fc.double({ min: 0, max: 0.99, noNaN: true }), fc.subarray([-1, 1, 2, 3]), async (day, [open, close], through, others) => {
    const { hallStatus } = await dining(atClock(day, clock(Math.floor(open + (close - open) * through))), indexOf([open, close], menusAround(day, others)))
    expect(hallStatus.value[HALL]?.isOpen).not.toBe(true)
  }))
})

test("[DINE-01] on a day with no menu, the map counts no hall as open or serving, whatever its usual hours", async () => {
  await fc.assert(fc.asyncProperty(aDay, aSpan, fc.double({ min: 0, max: 0.99, noNaN: true }), fc.subarray([-1, 1, 2, 3]), async (day, [open, close], through, others) => {
    const { dining: now, hallsNow } = await campus(atClock(day, clock(Math.floor(open + (close - open) * through))), indexOf([open, close], menusAround(day, others)))
    expect(hallsNow.value).toHaveLength(1)
    expect(now.value.open).toEqual([])
    expect(now.value.serving).toEqual([])
  }))
})

test("on a day with a menu, a hall within its hours is open till it closes, on the dining page and on the map, serving the hour's meal", async () => {
  await fc.assert(fc.asyncProperty(aDay, aSpan, fc.double({ min: 0, max: 0.99, noNaN: true }), async (day, [open, close], through) => {
    const minute = Math.floor(open + (close - open) * through)
    const [at, index] = [atClock(day, clock(minute)), indexOf([open, close], menusAround(day, [0, 1]))]
    const meal = minute < 600 ? "breakfast" : minute < 900 ? "lunch" : "dinner"
    const page = await dining(at, index)
    expect(page.hallStatus.value[HALL]).toEqual({ isOpen: true, closes: { day, minute: close } })
    expect(page.day.value).toBe(day)
    expect(said(page.menu.value)).toBe(`${day} ${meal}`)
    const map = await campus(at, index)
    expect(map.dining.value.open.map(({ id }) => id)).toEqual([HALL])
    expect(said(map.hallsNow.value[0].meal)).toBe(`${day} ${meal}`)
  }))
})

/** A moment after a hall's last close of a day, before midnight, and the first meal of the next day's menu */
const afterClose = fc.tuple(aDay, aSpan, fc.double({ min: 0, max: 0.99, noNaN: true }), someOf(MEALS), someOf(MEALS)).map(([day, [open, close], through, tonight, tomorrow]) => ({
  at:    atClock(day, clock(Math.floor(close + (1440 - close) * through))),
  index: indexOf([open, close], { [day]: tonight, [addDays(day, 1)]: tomorrow }),
  next:  `${addDays(day, 1)} ${tomorrow[0]}`,
  day
}))

test("[DINE-02] after a hall's last meal of the day, the dining page opens on the next day's first meal", async () => {
  await fc.assert(fc.asyncProperty(afterClose, async ({ at, index, next, day }) => {
    const page = await dining(at, index)
    expect(page.hallStatus.value[HALL]).toMatchObject({ isOpen: false, opens: { day: addDays(day, 1) } })
    expect(said(page.menu.value)).toBe(next)
  }))
})

test("[DINE-02] after a hall's last meal of the day, the map shows the next day's first meal as the hall's", async () => {
  await fc.assert(fc.asyncProperty(afterClose, async ({ at, index, next }) => {
    const map = await campus(at, index)
    expect(map.dining.value.open).toEqual([])
    expect(said(map.hallsNow.value[0].meal)).toBe(next)
  }))
})

test("[DINE-03] in the evening of a day with no dinner, the dining page shows the latest meal served, not the first", async () => {
  await fc.assert(fc.asyncProperty(aDay, aSpan, fc.double({ min: 0, max: 0.99, noNaN: true }), someOf(["breakfast", "brunch", "lunch"], 2), async (day, [open, close], through, meals) => {
    const { menu } = await dining(atClock(day, clock(Math.floor(900 + (close - 900) * through))), indexOf([open, close], { [day]: meals }))
    expect(menu.value?.meal).toBe(meals.at(-1))
  }))
})

test("the dining page opens on the hour's meal where it's served, brunch standing in for breakfast and lunch", async () => {
  await fc.assert(fc.asyncProperty(aDay, aSpan, fc.double({ min: 0, max: 0.99, noNaN: true }), someOf(MEALS), async (day, [open, close], through, meals) => {
    const minute = Math.floor(open + (close - open) * through)
    const wanted = minute < 600 ? "breakfast" : minute < 900 ? "lunch" : "dinner"
    const { menu } = await dining(atClock(day, clock(minute)), indexOf([open, close], { [day]: meals }))
    if (meals.includes(wanted))
      expect(menu.value?.meal).toBe(wanted)
    else if (wanted !== "dinner" && meals.includes("brunch"))
      expect(menu.value?.meal).toBe("brunch")
    expect(meals).toContain(menu.value?.meal)
  }))
})

test("[DINE-07] a dining page left open from one meal's hours into the next's moves to that meal", async () => {
  await fc.assert(fc.asyncProperty(aDay, fc.constantFrom([600, "breakfast", "lunch"] as const, [900, "lunch", "dinner"] as const), fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 20 }), async (day, [boundary, before, after], early, late) => {
    const { menu } = await dining(atClock(day, clock(boundary - early)), indexOf([360, 1380], { [day]: ["breakfast", "lunch", "dinner"] }))
    expect(menu.value?.meal).toBe(before)
    await vi.advanceTimersByTimeAsync((early + late) * 60_000)
    expect(menu.value?.meal).toBe(after)
  }))
})
