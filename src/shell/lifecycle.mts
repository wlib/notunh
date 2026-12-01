// Whether the page is in view and since when, for things that only run while it is; the one clock every page reads,
// which bruh samples (bruh/time) while the page is in view; whether this load begins a visit; and reloads. The page
// reloads after LONG_AWAY_MS or a new day away, when nothing in memory is worth keeping: phones have long since evicted
// the page anyway, and what was on screen an hour ago is stale. It also reloads for newer code, which nothing else can
// bring in. Neither happens while the page is busy with something a reload would lose, like a bus ride, and a deferred
// reload waits until the page is out of view, so no one sees it. Newer data needs no reload, as pages swap it in live, a newer build's too while its
// code waits (build.mts)

import { r, watch } from "bruh/reactive"
import { every, sampled } from "bruh/time"
import { HOUR, localDay } from "../shared/time.mts"
import { isNewBuild } from "./build.mts"
import { inView } from "./observed.mts"

const LONG_AWAY_MS = HOUR
export const TICK_MS = 15_000
/** Where sessionStorage keeps when the page was put away, or nothing while it's in view, for the next load to read */
const VISIT = "visit"

//#region Visits

// A visit is the time from opening a page until it's been away long enough for a fresh start: LONG_AWAY_MS, or into a
// new day. A reload keeps sessionStorage and the page's address; a new tab, or the Home Screen app opened anew, starts
// with neither. So the mark kept there says whether a load continues a visit, as a reload for newer code does, or
// begins one, as the reload for a fresh start does, though it shows the page it was left on

/** When the last page in this tab was put away, if it was, or undefined where there's been none */
const lastVisit = (): { left?: number } | undefined => {
  try {
    const kept = sessionStorage.getItem(VISIT)
    if (kept === null)
      return undefined
    const { left }: { left?: unknown } = Object(JSON.parse(kept))
    return { left: typeof left === "number" ? left : undefined }
  }
  catch {
    return undefined
  }
}

/** Whether the time from one moment to another is away long enough for a fresh start */
const isLongAwayFrom = (from: number, at: number) =>
  at - from >= LONG_AWAY_MS || localDay(at) !== localDay(from)

const last = lastVisit()
/**
 * Whether this load begins a visit: opened anew, or reloaded after long enough away, so nothing chosen in a visit
 * before, like a trip, is taken up again
 */
export const isNewVisit = last === undefined || last.left !== undefined && isLongAwayFrom(last.left, Date.now())
/** Whether the page was reloaded, rather than opened at an address asked for, as a link or one typed is */
const isReload = (() => {
  try {
    return (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload"
  }
  catch {
    return false
  }
})()

/** Whether the page loaded is the one an earlier visit was left on, reloaded for a fresh start, so not one asked for */
export const isLeftOver = last !== undefined && isNewVisit && isReload

// A page opened out of view, like in a background tab, has been away since it loaded, or reloaded there within a
// visit, as for newer code, since the page before it was put away
let hiddenAt = document.visibilityState === "hidden" ? (isNewVisit ? undefined : last?.left) ?? Date.now() : undefined

/** Marks when the page was put away, or that it's in view */
const markVisit = (left?: number) => {
  try {
    sessionStorage.setItem(VISIT, JSON.stringify(left === undefined ? {} : { left }))
  }
  catch {}
}
markVisit(hiddenAt)

//#endregion

/** Whether the page is in view, which polling, GPS, and the wake lock follow */
export const isVisible = r(hiddenAt === undefined)
/** Epoch milliseconds the page was loaded or last brought back into view, or undefined while it's out of view */
export const visibleSince = r(hiddenAt === undefined ? Date.now() : undefined)
/**
 * Epoch milliseconds, sampled every TICK_MS while the page is in view and at once on coming back, since timers sleep
 * with the page, and held while it's away
 */
export const now = sampled(() => Date.now(), inView(every(TICK_MS)))
/** Today in Durham, reaching what depends on it only when the day changes */
export const today = r(() => localDay(now.value))

/** Whether the page is in the middle of something a reload would lose, like riding a bus, which pages set */
export const isBusy = r(false)
/** Whether the page has been away long enough that a fresh start is due, once it's free */
const isStale = r(false)

const resume = () => {
  if (document.visibilityState !== "visible" || hiddenAt === undefined)
    return
  const at = Date.now()
  const isLongAway = isLongAwayFrom(hiddenAt, at)
  hiddenAt = undefined
  if (isLongAway && !isBusy.peek())
    return location.reload()
  markVisit()
  isStale.value ||= isLongAway
  visibleSince.value = at
  isVisible.value = true
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenAt ??= Date.now()
    markVisit(hiddenAt)
    visibleSince.value = undefined
    isVisible.value = false
  }
  else
    resume()
})
// Back from the back-forward cache, in case the visibility event didn't come with it
addEventListener("pageshow", resume)

// Newer code, or a fresh start put off while busy, reloads once it's due, the page is out of view, and it isn't busy
watch([isNewBuild, isStale, isVisible, isBusy], () => {
  if ((isNewBuild.value || isStale.value) && !isVisible.value && !isBusy.value)
    location.reload()
})
