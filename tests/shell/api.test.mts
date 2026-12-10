// The Worker's procedures as a page calls them (src/shell/api.mts, over bruh/rpc), against answers no Worker gives:
// a captive portal's sign-in page in place of every answer, an error with or without words, and no answer at all.
// Each procedure a page can call is tried, by the names the Worker's own module gives them, so one added is tried the
// day it's added. What a page shows of a failure is the error's message, as it is, so the message is what's judged

import { test, expect, vi, beforeEach, afterEach } from "vitest"
import fc from "fast-check"
import { browserStorage } from "../reminders/browser.mts"

/** Every procedure the Worker has, by name */
/**
 * The Worker's module, by a path TypeScript doesn't follow, as the Worker's files are typed by its own program
 * (worker/tsconfig.json) and not this one
 */
const WORKER_API = "../../worker/api.mts"
const NAMES = Object.keys((await import(/* @vite-ignore */ WORKER_API) as { api: object }).api)

type Remote = Record<string, (...given: unknown[]) => Promise<unknown>>

/** The page's side of the procedures, loaded afresh over a browser with nothing kept, whose fetches `answer` answers */
const page = async (answer: (url: string, init: RequestInit) => Promise<Response>) => {
  const { caches, locks, BroadcastChannel } = browserStorage()
  vi.stubGlobal("caches", caches)
  vi.stubGlobal("navigator", { locks, onLine: true })
  vi.stubGlobal("BroadcastChannel", BroadcastChannel)
  vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) => answer(input, init))
  vi.resetModules()
  return (await import("../../src/shell/api.mts")).api as unknown as Remote
}

/** What a call comes to: what it gave, or the words it failed with */
const outcome = (call: Promise<unknown>) =>
  call.then(value => ({ value }), (error: unknown) => ({ message: error instanceof Error ? error.message : String(error) }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] })
  // A deadline made by the platform is on the faked clock too, as one made by a timer is
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException("The operation timed out", "TimeoutError")), ms)
    return controller.signal
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const name = fc.constantFrom(...NAMES)
const PORTAL = "<!doctype html><html><head><title>Sign in to UNH-Guest</title></head><body><form action=\"/login\"><input name=\"user\"></form></body></html>"

/** What a failure may never show a person: the procedure's name with the status it answered, as bruh's own error reads */
const RAW = /\banswered \d{3}\b/

test("the Worker has procedures to try, and one that answers JSON gives it, and one that answers nothing gives nothing", async () => {
  expect(NAMES).toEqual(expect.arrayContaining(["sendCode", "verify", "makePin", "setGoing", "mark", "state"]))
  const answered: string[] = []
  const api = await page(async url => {
    answered.push(url)
    return url.endsWith("/forgetDevice") ? new Response(null, { status: 204 }) : Response.json({ ok: true })
  })
  expect(await api.sendCode("wildcat@unh.edu")).toEqual({ ok: true })
  expect(await api.forgetDevice()).toBeUndefined()
  expect(answered).toEqual(["/api/sendCode", "/api/forgetDevice"])
})

test("a procedure the Worker refuses fails in the Worker's own words, and one that can't be reached says so, offline or not", async () => {
  await fc.assert(fc.asyncProperty(name, fc.constantFrom(400, 401, 403, 404, 409, 410, 422), fc.stringMatching(/^[A-Z][a-z ]{3,40}$/), async (name, status, words) => {
    const api = await page(async () => new Response(words, { status }))
    expect(await outcome(api[name]())).toEqual({ message: words })
  }), { numRuns: 30 })
  const unreachable = await page(() => Promise.reject(new TypeError("Load failed")))
  expect(await outcome(unreachable.sendCode("wildcat@unh.edu"))).toEqual({ message: "Couldn't reach notunh." })
  vi.stubGlobal("navigator", { ...navigator, onLine: false })
  expect(await outcome(unreachable.sendCode("wildcat@unh.edu"))).toEqual({ message: "You're offline." })
})

test("[LOAD-02] a captive portal's sign-in page in place of an answer is a failure with a sentence to act on, for every procedure, and never the answer", async () => {
  await fc.assert(fc.asyncProperty(name, fc.constantFrom("text/html", "text/html; charset=utf-8", "text/plain"), async (name, type) => {
    const asked: string[] = []
    const api = await page(async url => {
      asked.push(url)
      return new Response(PORTAL, { status: 200, headers: { "content-type": type } })
    })
    const result = await outcome(api[name]())
    expect(asked).toEqual([`/api/${name}`])
    // Not an answer: nothing a page could take for a pin, a verdict, or a code sent
    expect(result).not.toHaveProperty("value")
    expect(result).toEqual({ message: expect.stringMatching(/\w+ \w+/) })
    expect((result as { message: string }).message).not.toMatch(RAW)
    expect((result as { message: string }).message).not.toContain(name)
  }), { numRuns: 30 })
})

test("[LOAD-03] a procedure that fails says the Worker's own words where it gave any, else a sentence, and never its own name and status", async () => {
  await fc.assert(fc.asyncProperty(name, fc.constantFrom(429, 500, 502, 503), fc.constantFrom("", "Internal Server Error", "Events are off for now", "Too much from here at once; try again in a minute"), async (name, status, words) => {
    const api = await page(async () => new Response(words, { status }))
    const result = await outcome(api[name]())
    // What already holds: it fails, in words
    expect(result).toEqual({ message: expect.stringMatching(/\S/) })
    const { message } = result as { message: string }
    expect(message).not.toMatch(RAW)
    expect(message).not.toContain(name)
    // The Worker's own sentence is the one shown, where it's one a person can act on
    if (/ /.test(words) && words !== "Internal Server Error")
      expect(message).toBe(words)
  }), { numRuns: 60 })
})

test("[LOAD-04] a procedure that never answers is given up within twenty seconds, with a sentence, for every procedure", async () => {
  await fc.assert(fc.asyncProperty(name, async name => {
    const signals: (AbortSignal | null | undefined)[] = []
    // As a fetch does: it never answers, and rejects once whoever asked gives up on it
    const api = await page((_, { signal }) => new Promise<Response>((_, reject) => {
      signals.push(signal)
      signal?.addEventListener("abort", () => reject(signal.reason))
    }))
    const result = Promise.race([outcome(api[name]()), new Promise<"still waiting">(resolve => setTimeout(() => resolve("still waiting"), 20_000))])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(signals).toHaveLength(1)
    expect(await result).toEqual({ message: expect.stringMatching(/\w+ \w+/) })
  }), { numRuns: 10 })
})
