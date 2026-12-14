// Whether the device's clock agrees with the site's, as every page works out what it says of time from the device's
// (lifecycle.mts): a phone ten minutes slow shows a bus gone six minutes as one to leave for now (SHELL-07). Nothing
// here corrects the clock; a page only says it's off

import { type Read, r } from "bruh/reactive"

/** ms the device's clock may be off the site's before a page says so: a bus is caught or missed by less than more */
const CLOCK_SLACK_MS = 120_000

/** ms a request may take and still tell the time, as half of it is how far off its reading may be */
const CLOCK_PATIENCE_MS = 10_000

/** ms the device's clock runs ahead of the site's, behind where negative, or undefined until an answer has said */
const clockAhead = r<number>()

/** Whether the device's clock is off the site's by enough that the times a page works out from it are wrong */
export const isClockOff: Read<boolean> = r(() => Math.abs(clockAhead.value ?? 0) > CLOCK_SLACK_MS)

/**
 * Takes an answer made just now as a reading of the site's clock: its Date header, which is to the second, against the
 * device's clock halfway through the request, which began at `asked` on performance.now(). Only a live answer of this
 * origin's tells the time, as a cached one says when it was kept, and another origin's hides the header
 */
export const hearClock = (response: Response, asked: number) => {
  const elapsed = performance.now() - asked
  const said = Date.parse(response.headers.get("date") ?? "")
  if (Number.isFinite(said) && elapsed < CLOCK_PATIENCE_MS)
    clockAhead.value = Date.now() - elapsed / 2 - said
}

/**
 * Asks the site the time once, past the service worker and every cache, for a page that has asked the Worker nothing
 * yet, as a device with nothing kept for it never does. Offline, there's no clock to compare with
 */
export const askClock = async () => {
  const asked = performance.now()
  await fetch("/", { method: "HEAD", cache: "no-store" }).then(response => hearClock(response, asked), () => {})
}
