// A parking link's stay and purpose (parkingOf in src/map/link.mts, through pageOf): a stay that makes sense is read
// as asked and written back the same; one that doesn't, a leave at or before its arrive or a time that isn't one, is
// never turned into some other stay; and a purpose parking doesn't know is left out

import { test, expect } from "vitest"
import fc from "fast-check"
import { fieldOf, pageOf, urlOf } from "../../src/map/link.mts"
import { AREAS } from "../../src/parking/areas.mts"
import { atClock } from "../../src/shared/time.mts"

/** A minute within a year either side of a day in term, on Durham's clock, which a link's field can hold */
const aMinute = fc.integer({ min: -365 * 24 * 60, max: 365 * 24 * 60 }).map(minutes => atClock("2026-10-07", "12:00") + minutes * 60_000)
  // An hour the clocks skip or repeat has no one field, and is SHELL's to say
  .filter(at => atClock(fieldOf(at).slice(0, 10), fieldOf(at).slice(11)) === at)
const aPath = fc.oneof(fc.constant("/map/parking"), fc.constant("/map/parking/Kingsbury+Hall"), fc.constantFrom(...AREAS).map(({ id }) => urlOf({ kind: "area", id })))
const aPurpose = fc.constantFrom("class", "errand", "event", "visit")

const stayOf = (path: string, search: string) => {
  const page = pageOf(path, search)
  return page && (page.kind === "parking" || page.kind === "area") ? page : undefined
}

test("[G-34] a stay that makes sense is read as asked, with what it's for, and written back as the same link", () =>
  fc.assert(fc.property(aPath, aMinute, fc.integer({ min: 1, max: 72 * 60 }), fc.option(aPurpose, { nil: undefined }), (path, from, minutes, purpose) => {
    const to = from + minutes * 60_000
    fc.pre(atClock(fieldOf(to).slice(0, 10), fieldOf(to).slice(11)) === to)
    const search = `?arrive=${fieldOf(from)}&leave=${fieldOf(to)}${purpose ? `&for=${purpose}` : ""}`
    const page = stayOf(path, search)!
    expect(page.stay).toEqual({ from, to })
    expect(page.purpose).toBe(purpose)
    expect(urlOf(page)).toBe(path + search)
  }))
)

test("[G-34] a leave at or before its arrive, a time that isn't one, and a purpose parking doesn't know are never read as some other stay or purpose", () =>
  fc.assert(fc.property(aPath, aMinute, fc.integer({ min: 0, max: 72 * 60 }), fc.constantFrom("nap", "", "CLASS", "visit "), fc.constantFrom("tomorrow", "", "12:00", "2026-10-07 12:00"), (path, from, minutes, purpose, junk) => {
    const backwards = stayOf(path, `?arrive=${fieldOf(from)}&leave=${fieldOf(from - minutes * 60_000)}&for=${purpose}`)!
    expect(backwards.stay).toBeUndefined()
    expect(backwards.purpose).toBeUndefined()
    expect(stayOf(path, `?arrive=${junk}&leave=${fieldOf(from)}`)!.stay).toBeUndefined()
    expect(stayOf(path, `?arrive=${fieldOf(from)}&leave=${junk}`)!.stay).toBeUndefined()
  }))
)
