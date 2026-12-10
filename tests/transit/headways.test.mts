// How often a route's buses come, as a stop's page says of a route that runs by headway with no bus followed
// (waitEstimate in src/transit/models/estimates.mts, by src/map/ui/StopView.tsx): told only from enough headways
// seen at that hour, and never a wait longer than the buses are apart

import { test, expect } from "vitest"
import fc from "fast-check"
import { waitEstimate } from "../../src/transit/models/estimates.mts"
import { type Cell, emptyModel, hourAt } from "../../src/transit/models/model.mts"

/** A model that has seen `n` headways of a route at every hour, of some mean and spread, in seconds */
const seen = (route: string, n: number, mean: number, deviation: number) => ({
  ...emptyModel(),
  headways: { [route]: Array.from({ length: 48 }, (): Cell => [n, n * mean, n * (mean ** 2 + deviation ** 2)]) }
})

const at = fc.integer({ min: Date.UTC(2026, 0, 1) / 1000, max: Date.UTC(2027, 0, 1) / 1000 })
const headway = fc.integer({ min: 120, max: 3600 })
const share = fc.double({ min: 0, max: 1.5, noNaN: true })

test("how often a route's buses come is their mean headway at that hour, and half the time the wait is no longer than it, and never none", () =>
  fc.assert(fc.property(at, fc.integer({ min: 20, max: 500 }), headway, share, (at, n, mean, share) => {
    const estimate = waitEstimate(seen("R", n, mean, mean * share), "R", at)!
    expect(estimate.headway).toBeCloseTo(mean, 6)
    expect(estimate.wait).toBeGreaterThan(0)
    expect(estimate.wait).toBeLessThanOrEqual(estimate.headway * (1 + share ** 2))
  }))
)

test("buses like clockwork are waited for half their headway at the median, give or take", () =>
  fc.assert(fc.property(at, headway, (at, mean) => {
    const { wait } = waitEstimate(seen("R", 100, mean, 0), "R", at)!
    expect(wait / mean).toBeGreaterThan(0.45)
    expect(wait / mean).toBeLessThan(0.55)
  }))
)

test("with fewer than twenty headways seen at an hour, or none of that route, nothing is said of how often its buses come", () =>
  fc.assert(fc.property(at, fc.integer({ min: 0, max: 19 }), headway, (at, n, mean) => {
    expect(waitEstimate(seen("R", n, mean, 60), "R", at)).toBeUndefined()
    expect(waitEstimate(seen("R", 100, mean, 60), "S", at)).toBeUndefined()
    const model = seen("R", 100, mean, 60)
    model.headways.R[hourAt(at)] = [0, 0, 0]
    expect(waitEstimate(model, "R", at)).toBeUndefined()
  }))
)
