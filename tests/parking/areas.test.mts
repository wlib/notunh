// The parking areas as a person names them and as a permit holder is ranked them: an id is one area's however it's
// capitalized, so a link typed in lower case can only mean one; and with a permit, the lots it's good for are ranked
// among the few shown near a destination, ahead of the meters that cost money

import { readFile } from "node:fs/promises"
import { test, expect } from "vitest"
import fc from "fast-check"
import * as v from "valibot"
import { type Permit, type Stay, holds, inWinterSeason, options, shortlist } from "../../src/parking/model.mts"
import { Gazetteer } from "../../src/places/gazetteer.mts"
import { type Day, HOUR, addDays, atClock, weekday } from "../../src/shared/time.mts"
import { areas } from "./fixtures.mts"

const gazetteer = v.parse(Gazetteer, JSON.parse(await readFile(new URL("../fixtures/data/src/map/gazetteer.json", import.meta.url), "utf8")))

/** Thompson Hall, the middle of campus as far as these go */
const MIDDLE = gazetteer.places.find(({ name }) => name === "Thompson Hall")!.at

/** The buildings within a few blocks of the middle of campus, where someone with a permit is headed */
const onCampus = gazetteer.places.filter(({ kind, at }) => kind === "building" && Math.hypot((at[0] - MIDDLE[0]) * 0.73, at[1] - MIDDLE[1]) < 0.006)

/** A weekday outside the winter season, some days from a day in term */
const aWeekday = fc.integer({ min: 0, max: 400 }).map(days => addDays("2026-09-01", days)).filter(day => weekday(day) < 5 && !inWinterSeason(day))
/** A stay within the hours permits are checked and meters charge: from 8 to 2, for one to four hours */
const aClassDay: fc.Arbitrary<Stay> = fc.tuple(aWeekday, fc.integer({ min: 8, max: 14 }), fc.integer({ min: 1, max: 4 })).map(([day, hour, hours]) => {
  const from = atClock(day, `${String(hour).padStart(2, "0")}:00`)
  return { from, to: from + hours * HOUR }
})
const aKind = fc.constantFrom<Permit>("commuter", "faculty")

/** Whether the few areas a sheet shows for a stay (shortlist) include one the permit is good for, where any such area fits at all */
const showsOwn = (permit: Permit, stay: Stay, to: { lon: number, lat: number }) => {
  const ranked = options(areas, { permit }, stay, [], { to })
  const own = ranked.filter(option => option.fits === "yes" && holds(option.area, permit))
  return own.length === 0 || shortlist(ranked, permit).some(option => own.includes(option))
}

test("an area's id is its own however it's capitalized, and so is its name", () => {
  for (const key of ["id", "name"] as const)
    expect(new Set(areas.map(area => area[key].toLocaleLowerCase())).size).toBe(areas.length)
})

test("there are buildings on campus to park near, and each kind of permit has lots of its own", () => {
  expect(onCampus.length).toBeGreaterThan(10)
  for (const permit of ["commuter", "faculty"] as const)
    expect(areas.some(area => holds(area, permit))).toBe(true)
})

test("with a permit, every lot it's good for fits a weekday stay and costs nothing", () =>
  fc.assert(fc.property(aKind, aClassDay, (permit, stay) => {
    for (const option of options(areas, { permit }, stay, []).filter(option => holds(option.area, permit)))
      expect(option).toMatchObject({ fits: "yes", why: "Your permit", cost: 0 })
  }))
)

test("[PARK-03] with a permit, the few areas shown near a destination include a lot the permit is good for, not paid meters alone", () =>
  fc.assert(fc.property(aKind, aClassDay, fc.constantFrom(...onCampus), (permit, stay, { at: [lon, lat] }) => {
    expect(showsOwn(permit, stay, { lon, lat })).toBe(true)
  }))
)

test("[PARK-03] a commuter at the Memorial Union Building on a weekday afternoon is shown a commuter lot", () => {
  const [lon, lat] = gazetteer.places.find(({ name }) => name === "Memorial Union Building")!.at
  const day: Day = fc.sample(aWeekday, { numRuns: 1, seed: 1 })[0]
  const from = atClock(day, "13:00")
  expect(showsOwn("commuter", { from, to: from + 3 * HOUR }, { lon, lat })).toBe(true)
})
