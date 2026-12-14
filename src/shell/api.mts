// The Worker's procedures (worker/api.mts) as a page or the service worker calls them, through bruh/rpc: each a POST
// of its arguments to /api/<name>, as this device where it keeps an id and secret (src/reminders/browser/store.mts),
// answered with what the procedure returns, or refused in the Worker's own words. `#api` is this module in the
// browser and the Worker's own module elsewhere (package.json), whose declarations give these their types
// (`npm run typecheck` emits them).
//
// Whatever else comes back fails in words a page shows as they are, never as bruh's own error, which names the
// procedure and its status for a developer: a request that can't reach the Worker, offline or not; one with no answer
// in 15 s, as one taking longer has stalled; an answer that isn't the Worker's, as a captive portal's sign-in page in
// place of every answer is, which bruh would take for the answer itself; and a failure that isn't a refusal (a 5xx,
// 408, or 429), in the Worker's own sentence where it gave one, else a sentence of ours. Each answer is read whole
// here, so a body that stalls is under the same deadline. The Worker's other routes a page asks, as calendar files
// are (src/courses/browser/calendars.mts), are asked the same way, each knowing its own answer

import { remote } from "bruh/rpc"
import { abortSignalAnyPolyfill } from "bruh/polyfills/abort-signal-any"
import type { Api } from "../../.types/worker/api.d.mts"
import { bearerOf } from "../../worker/session.mts"
import { deviceKept } from "../reminders/browser/store.mts"
import { hearClock } from "./clock.mts"

/** What a request says where it can't reach the Worker as the browser is offline */
export const OFFLINE = "You're offline."
const UNREACHED = "Couldn't reach notunh."
const STALLED = "Couldn't hear back from notunh. Try again in a minute."
const NOT_OURS = "Couldn't reach notunh. If you're on Wi-Fi that needs a sign-in, sign in and try again."
const FAILED = "notunh couldn't do that just now. Try again in a minute."

const ANSWER_TIMEOUT_MS = 15_000

// iOS only has AbortSignal.any from 17.4
abortSignalAnyPolyfill()

const isJson = (response: Response) =>
  /^application\/json\s*(;|$)/i.test(response.headers.get("content-type") ?? "")

/** Whether an ok answer is one bruh/rpc reads as the procedure's value, as the Worker's always are */
const isProcedures = (response: Response) =>
  response.status === 204 || response.headers.get("bruh-rpc") === "response" || isJson(response)

/** Whether a failed answer is a refusal, which bruh/rpc gives as Refused in the Worker's words, as it should */
const isRefusal = ({ status }: Response) =>
  status >= 400 && status < 500 && status !== 408 && status !== 429

/**
 * The Worker's own sentence in a failed answer: plain text, short, and not the status's bare name, which is all
 * an error the Worker didn't word says (Hono's "Internal Server Error")
 */
const wordsOf = (response: Response, text: string) => {
  const words = text.trim()
  const isPlain = /^text\/plain\s*(;|$)/i.test(response.headers.get("content-type") ?? "")
  return isPlain && /\S \S/.test(words) && words.length <= 200 && !/^[A-Z][a-z]*( [A-Z][a-z]*)*$/.test(words)
    ? words
    : undefined
}

/**
 * A request of the Worker's that gives its answer, read whole, or a refusal in the Worker's words, or else fails in a
 * sentence, as above. What's an answer is the route's to say: a procedure's is JSON, bruh/rpc's own, or nothing
 */
export const askWorker = async (input: RequestInfo | URL, init: RequestInit = {}, isAnswer: (response: Response, text: string) => boolean = isProcedures) => {
  const deadline = AbortSignal.timeout(ANSWER_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
  let response: Response, text: string
  const asked = performance.now()
  try {
    response = await fetch(input, { ...init, signal })
    // Every answer of the Worker's is made just now, so it's a reading of the site's clock too (clock.mts)
    hearClock(response, asked)
    text = await response.text()
  }
  catch (error) {
    if (init.signal?.aborted)
      throw error
    throw new Error(deadline.aborted ? STALLED : navigator.onLine ? UNREACHED : OFFLINE)
  }
  if (response.ok ? !isAnswer(response, text) : !isRefusal(response))
    throw new Error(response.ok ? NOT_OURS : wordsOf(response, text) ?? FAILED)
  return new Response(response.status === 204 ? null : text, response)
}

export const api = remote<Api>("/api", {
  headers: async (): Promise<HeadersInit> => {
    const kept = await deviceKept().catch(() => undefined)
    return kept ? { authorization: bearerOf({ device: kept.id, secret: kept.secret }) } : {}
  },
  fetch: (input, init) => askWorker(input, init)
})
