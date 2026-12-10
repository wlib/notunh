// What a page observes over time is bruh's (bruh/time): the clock as a sampled value, live sources as polls, and
// files as resources. What's here is the page's policy for them, which bruh can't know: that a phone suspends a
// page's timers with it, so a cadence keeps to the page being in view and pulses once more as it comes back; that a
// request taking too long has stalled, and is given up on as failed, saying why; that a live source refusing is asked
// less often, or when it says, until it answers; and how an immutable file loads.
//
// Immutable files are those named by their content: the data files a page's head names (build.mts), and the files
// those name in turn, like dining's menus. A load is given up on if it hasn't started to answer in 15 s, or hasn't
// finished in a minute, so a stalled one holds nothing up, and a file that doesn't fit its schema is a failed load
// like any other. A file that failed is asked for again past every cache (cache: "reload", which the service worker
// honors, keeping the fresh copy over the one it had), so a malformed copy a cache kept is replaced rather than read
// again. Failures are retried after 5 s, 15 s, 1 min, then every 5 min, and at once when the page comes back into
// view or the browser back online, until the file loads or isn't wanted any more. A file
// of a newer version than the code running reads (src/shared/format.mts) isn't asked for again, as only newer code
// reads it: its retries fail at once. The head fetches its data files itself as the page is parsed, alongside the code
// (Head.tsx), and a file's first load takes that response

import { type Cadence, type Observed, backoff, resource } from "bruh/time"
import { type Read, r } from "bruh/reactive"
import { abortSignalAnyPolyfill } from "bruh/polyfills/abort-signal-any"
import { type By, isNewerFormat, readJson } from "../shared/json.mts"
import { format } from "../shared/format.mts"

const REQUEST_TIMEOUT_MS = 15_000
const LOAD_TIMEOUT_MS = 60_000

/**
 * A cadence's pulses while the page is in view, and one at once on coming back, after which the cadence starts over.
 * bruh listens to no global, so this is what hears the page go out of view and come back, by visibilitychange or,
 * from the back-forward cache, pageshow
 */
export const inView = (cadence: Cadence): Cadence => pulse => {
  let stop = document.visibilityState === "visible" ? cadence(pulse) : undefined
  const changed = () => {
    if (document.visibilityState !== "visible") {
      stop?.()
      stop = undefined
    }
    else if (!stop) {
      stop = cadence(pulse)
      pulse()
    }
  }
  document.addEventListener("visibilitychange", changed)
  addEventListener("pageshow", changed)
  return () => {
    stop?.()
    stop = undefined
    document.removeEventListener("visibilitychange", changed)
    removeEventListener("pageshow", changed)
  }
}

/** A cadence's pulses, and one each time the browser comes back online, when what failed offline may well load */
export const andOnline = (cadence: Cadence): Cadence => pulse => {
  const stop = cadence(pulse)
  addEventListener("online", pulse)
  return () => {
    stop()
    removeEventListener("online", pulse)
  }
}

/** Whether the browser says it's online, as it changes */
export const isOnline = r(navigator.onLine)
addEventListener("online", () => isOnline.value = true)
addEventListener("offline", () => isOnline.value = false)

/**
 * What a page says of files it hasn't got, like "the bus timetable", as they're tried again, or, offline, as they wait
 * for the browser to be back online, which retries them at once (andOnline)
 */
export const notLoaded = (what: readonly string[], isOffline = !isOnline.value) => {
  const list = new Intl.ListFormat("en", { type: "conjunction" }).format(what)
  return isOffline
    ? `You're offline, so ${list} couldn't load, and will once you're back online.`
    : `Couldn't load ${list} yet. Trying again…`
}

// iOS only has AbortSignal.any from 17.4, which bruh/time uses for an evaluation's deadline
abortSignalAnyPolyfill()

/** An evaluation for bruh/time that answers once, as a request does */
export type Ask<I, T> = (input: I, signal: AbortSignal) => Promise<T>

/**
 * An evaluation whose failures are told to `onError` as they happen, its deadline's included, but for one abandoned
 * since, which has nothing to say
 */
export const reported = <I, T,>(evaluate: Ask<I, T>, onError: (error: unknown) => void = console.error): Ask<I, T> => async (input, signal) => {
  try {
    return await evaluate(input, signal)
  }
  catch (error) {
    const isLate = signal.aborted && (signal.reason as Error | undefined)?.name === "TimeoutError"
    if (!signal.aborted || isLate)
      onError(isLate ? signal.reason : error)
    throw error
  }
}

/**
 * How a poll of a live source asks (bruh/time's poll, with `active: isVisible`): one ask at a time, each given up on
 * after 15 s, as one taking longer has stalled and would hold up the next ones
 */
export const LIVE = { timeout: REQUEST_TIMEOUT_MS }

/** How long after each ask refused in a row a live source is next asked, the last again after any more */
const BACKOFF_MS = [5_000, 15_000, 60_000]
// A pulse due just as a wait ends, a moment early by when the ask before started, asks
const LEEWAY_MS = 1_000
// The most a source's own word on when to ask again is waited for, so a wrong one can't keep it away for good
const MOST_TOLD_MS = 5 * 60_000

/** The answer an ask failed with, where it was answered and refused, as a fetch of JSON fails (src/shared/json.mts) */
const refusalOf = (error: unknown) =>
  error instanceof Error && error.cause instanceof Response ? error.cause : undefined

/**
 * Milliseconds a refusal says to wait before asking again: its Retry-After, in seconds or as a date, else its
 * x-ratelimit-reset, an epoch second, as Umo's are, or seconds where it's too small to be one. A browser reads them
 * only where the source exposes them to it
 */
const toldToWait = (refusal: Response, now = Date.now()) => {
  const after = refusal.headers.get("retry-after")?.trim()
  const reset = Number(refusal.headers.get("x-ratelimit-reset") ?? NaN)
  const wait =
    after                 ? (/^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now) :
    reset > 1_000_000_000 ? reset * 1000 - now :
    reset >= 0            ? reset * 1000 :
                            0
  return Math.min(MOST_TOLD_MS, Math.max(0, wait || 0))
}

/**
 * An ask of a live source that, once the source refuses it, isn't asked again for a while, longer after each refusal
 * in a row (BACKOFF_MS), or as long as the source said to wait, failing meanwhile as it last did without asking. Its
 * first answer puts it back to asking at the poll's pace. A failure with no answer, offline or stalled, is no reason
 * to wait, as the source never heard it, and the next ask is what finds it back soonest
 */
export const backingOff = <I, T,>(evaluate: Ask<I, T>): Ask<I, T> => {
  let refusals = 0
  let until = 0
  let last: unknown
  return async (input, signal) => {
    const asked = Date.now()
    if (asked + LEEWAY_MS < until)
      throw last
    try {
      const value = await evaluate(input, signal)
      refusals = 0
      return value
    }
    catch (error) {
      const refusal = refusalOf(error)
      if (refusal) {
        until = Math.max(asked + BACKOFF_MS[Math.min(refusals++, BACKOFF_MS.length - 1)], Date.now() + toldToWait(refusal))
        last = error
      }
      throw error
    }
  }
}

/** How a file is read from its response, given the init it was fetched with, for any file it names in turn */
export type Loader<T> = (response: Response, init: RequestInit) => Promise<T>

/** A loader of JSON of our own making, by its format, or by a schema it must fit, which is a format of version 0 */
export const jsonOf = <T,>(by: By<T>): Loader<T> => {
  const known = "upgrades" in by ? by : format(by)
  return response => readJson(response, known)
}

/** How a resource of an immutable file asks: each load given up on after a minute, and one that failed tried again */
export const LOADING = { retry: andOnline(inView(backoff([5_000, 15_000, 60_000, 5 * 60_000]))), timeout: LOAD_TIMEOUT_MS }

/** The response the head started fetching for a file, if it did and no load has taken it yet */
const started = (url: string) => {
  const link = document.querySelector<HTMLLinkElement & { response?: Promise<Response> }>(`link[data-name][href="${url}"]`)
  const response = link?.response
  delete link?.response
  return response
}

/** A file's response, which hasn't started to come in REQUEST_TIMEOUT_MS, so has stalled */
const unanswered = (url: string) =>
  new DOMException(`${url} didn't answer in ${REQUEST_TIMEOUT_MS / 1000} s`, "TimeoutError")

/** A promise, or its signal's reason if that aborts first, as the head's fetches can't be aborted */
const until = <T,>(promise: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    promise.then(resolve, reject)
  })

/** Files of a newer version than this code reads, by URL, with why they failed, which no retry changes */
const newer = new Map<string, unknown>()

/**
 * Loading immutable files by URL, for a resource to evaluate with LOADING: the head's response first, past every
 * cache for a file that failed until it loads, and each failure told to `onError`, but for one of a newer version
 * than this reads, which fails again at once, told no more and never asked for again
 */
export const loadFile = <T,>(load: Loader<T>, onError: (error: unknown) => void = console.error): Ask<string, T> => {
  const failed = new Set<string>()
  const evaluate = reported<string, T>(async (url, signal) => {
    const init: RequestInit = { signal, cache: failed.has(url) ? "reload" : "default" }
    // Given up on where it hasn't started to answer in time, but not once it has, as a large file may take a while
    const stalled = new AbortController()
    const timer = setTimeout(() => stalled.abort(unanswered(url)), REQUEST_TIMEOUT_MS)
    const answering = AbortSignal.any([signal, stalled.signal])
    try {
      const response = await until((!failed.has(url) && started(url)) || fetch(url, { ...init, signal: answering }), answering)
      clearTimeout(timer)
      const value = await until(load(response, init), signal)
      failed.delete(url)
      return value
    }
    catch (error) {
      clearTimeout(timer)
      failed.add(url)
      if (isNewerFormat(error))
        newer.set(url, error)
      throw error
    }
  }, onError)
  return (url, signal) => newer.has(url) ? Promise.reject(newer.get(url)) : evaluate(url, signal)
}

/** An immutable file's value, loaded once read, however many tries it takes, and again for each URL wanted after */
export const immutable = <T,>(url: Read<string>, load: Loader<T>, onError?: (error: unknown) => void): Observed<T> =>
  resource(url, loadFile(load, onError), LOADING)
