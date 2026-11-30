// What a page observes over time is bruh's (bruh/time): the clock as a sampled value, live sources as polls, and
// files as resources. What's here is the page's policy for them, which bruh can't know: that a phone suspends a
// page's timers with it, so a cadence keeps to the page being in view and pulses once more as it comes back; that a
// request taking too long has stalled, and is given up on as failed, saying why; and how an immutable file loads.
//
// Immutable files are those named by their content: the data files a page's head names (build.mts), and the files
// those name in turn, like dining's menus. A load is given up on after a minute, so a stalled one holds nothing up,
// and a file that doesn't fit its schema is a failed load like any other. A file that failed is asked for again past
// every cache (cache: "reload", which the service worker honors, keeping the fresh copy over the one it had), so a
// malformed copy a cache kept is replaced rather than read again. Failures are retried after 5 s, 15 s, 1 min, then
// every 5 min, and at once when the page comes back into view, until the file loads or isn't wanted any more. A file
// of a newer version than the code running reads (src/shared/format.mts) isn't asked for again, as only newer code
// reads it: its retries fail at once. The head fetches its data files itself as the page is parsed, alongside the code
// (Head.tsx), and a file's first load takes that response

import { type Cadence, type Observed, backoff, resource } from "bruh/time"
import type { Read } from "bruh/reactive"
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

/** How a file is read from its response, given the init it was fetched with, for any file it names in turn */
export type Loader<T> = (response: Response, init: RequestInit) => Promise<T>

/** A loader of JSON of our own making, by its format, or by a schema it must fit, which is a format of version 0 */
export const jsonOf = <T,>(by: By<T>): Loader<T> => {
  const known = "upgrades" in by ? by : format(by)
  return response => readJson(response, known)
}

/** How a resource of an immutable file asks: each load given up on after a minute, and one that failed tried again */
export const LOADING = { retry: inView(backoff([5_000, 15_000, 60_000, 5 * 60_000])), timeout: LOAD_TIMEOUT_MS }

/** The response the head started fetching for a file, if it did and no load has taken it yet */
const started = (url: string) => {
  const link = document.querySelector<HTMLLinkElement & { response?: Promise<Response> }>(`link[data-name][href="${url}"]`)
  const response = link?.response
  delete link?.response
  return response
}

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
    try {
      const value = await until(((!failed.has(url) && started(url)) || fetch(url, init)).then(response => load(response, init)), signal)
      failed.delete(url)
      return value
    }
    catch (error) {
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
