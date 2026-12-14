// The device's clock against the site's (src/shell/clock.mts): an answer's Date header is a reading of the site's
// clock, and a page says the device's is off only past the slack a bus is caught or missed by

import { expect } from "vitest"
import { test, fc } from "@fast-check/vitest"
import { hearClock, isClockOff } from "../../src/shell/clock.mts"

/** An answer the site made `ahead` ms ago by the device's clock, as one whose clock runs that far ahead hears it */
const answered = (ahead: number) =>
  new Response(null, { headers: { date: new Date(Date.now() - ahead).toUTCString() } })

// Further than two seconds either side of the two minutes' slack, as the header is to the second
const skew = fc.oneof(fc.integer({ min: 0, max: 118_000 }), fc.integer({ min: 122_000, max: 86_400_000 })).chain(ms => fc.constantFrom(ms, -ms))

test.prop([skew])("[SHELL-07] a device whose clock is over two minutes off the site's, ahead or behind, is said to be off, and one within isn't", ahead => {
  hearClock(answered(ahead), performance.now())
  expect(isClockOff.peek()).toBe(Math.abs(ahead) > 120_000)
})

test("an answer that says no time, or took too long to say it, tells nothing of the clock", () => {
  hearClock(answered(0), performance.now())
  hearClock(new Response(null), performance.now())
  hearClock(answered(3_600_000), performance.now() - 60_000)
  expect(isClockOff.peek()).toBe(false)
})
