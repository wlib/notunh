// Mobile Safari itself, in a booted iOS Simulator, driven through safaridriver (`safari:useSimulator`) by the few
// WebDriver commands here: `test` gives each test `safari`, one session for the whole run, and the site's server as
// `fixture`. For what only the real thing shows, as Playwright's WebKit is a desktop build: the back-forward cache,
// which it restores pages from, and Safari's own storage rules. `npm run test:ios` runs tests/ios/ alone, and every
// test is skipped, saying why, where there's no safaridriver, no booted simulator, or no session to be had (once:
// `safaridriver --enable`, and Develop > Allow Remote Automation in the simulator's Safari settings).
//
// What it can't do: run a script before a page's own (so no map exposed, no faked clock or position), route or block
// a request, touch the page as a finger does (its clicks are a script's), raise the software keyboard, or touch
// Safari's own interface. Its window's storage is gone with the session. And the simulator is not cut off from the
// internet as the browsers' contexts are, so a page opened here asks whatever it asks: keep to pages that ask only
// this machine, and never open a laundry room against a Worker started any way but `startWorker`, whose guard
// refuses the vendor

import { spawn, spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { createServer, type AddressInfo } from "node:net"
import { test as base, expect } from "@playwright/test"
import { type Fixture, type Worker, startFixture, startWorker } from "../browser/fixture.mts"

/** A session with Mobile Safari */
export type Safari = {
  /** Opens a URL, and waits for its load */
  go: (url: string) => Promise<void>,
  url: () => Promise<string>,
  /**
   * Runs the body of an async function in the page, with what it's given as `arguments`, and gives what it returns,
   * which must be JSON: `await safari.run<string>("return document.title")`
   */
  run: <T>(body: string, ...given: unknown[]) => Promise<T>,
  /**
   * Clicks the first element a CSS selector finds, by script: neither safaridriver's click of an element nor its
   * touch actions sent the page anything in the simulator when this was written, so no real finger is to be had
   */
  click: (selector: string) => Promise<void>,
  /** Saves a screenshot of the page as a PNG */
  shoot: (path: string) => Promise<void>,
  /** The simulator safaridriver chose, by its UDID, for `xcrun simctl` to change its settings */
  udid: string
}

const DRIVER = "/usr/bin/safaridriver"

/** Why there's no simulator to drive, if there's none, found once as the tests are read */
const missing = () => {
  if (process.platform !== "darwin")
    return "Mobile Safari is driven on a Mac alone"
  if (spawnSync(DRIVER, ["--version"]).status !== 0)
    return "safaridriver isn't here (it comes with Safari)"
  const listed = spawnSync("xcrun", ["simctl", "list", "devices", "booted", "-j"], { encoding: "utf8" })
  const booted = listed.status === 0 ? Object.values((JSON.parse(listed.stdout) as { devices: Record<string, unknown[]> }).devices).flat() : []
  return booted.length ? undefined : "no iOS Simulator is booted (open Simulator, or `xcrun simctl boot <device>`)"
}

let unavailable = missing()

/** A port nothing listens on, for safaridriver to */
const freePort = () =>
  new Promise<number>(resolve => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })

/** A session of safaridriver's at an origin, by the WebDriver commands the tests need */
const sessionAt = async (driver: string) => {
  const ask = async <T,>(method: string, path: string, body?: unknown) => {
    const answer = await fetch(driver + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    const { value } = await answer.json() as { value: T & { error?: string, message?: string } | null }
    if (value?.error)
      throw new Error(`${value.error}: ${value.message}`)
    return value as T
  }
  const { sessionId, capabilities } = await ask<{ sessionId: string, capabilities: { "safari:deviceUDID": string } }>("POST", "/session", { capabilities: { alwaysMatch: { browserName: "Safari", platformName: "iOS", "safari:useSimulator": true } } })
  const session = `/session/${sessionId}`
  const safari: Safari = {
    go:    async url => void await ask("POST", `${session}/url`, { url }),
    url:   () => ask<string>("GET", `${session}/url`),
    run:   <T,>(body: string, ...given: unknown[]) =>
      ask<T>("POST", `${session}/execute/async`, { script: `const done = arguments[arguments.length - 1]; (async function() { ${body} }).apply(null, [...arguments].slice(0, -1)).then(done, error => done({ thrown: String(error) }))`, args: given }).then(value => {
        const thrown = (value as { thrown?: string } | null)?.thrown
        if (thrown)
          throw new Error(thrown)
        return value
      }),
    click: selector => safari.run("document.querySelector(arguments[0]).click()", selector),
    shoot: async path => writeFileSync(path, Buffer.from(await ask<string>("GET", `${session}/screenshot`), "base64")),
    udid:  capabilities["safari:deviceUDID"]
  }
  return { safari, close: () => ask("DELETE", session) }
}

export const test = base.extend<{ hasWorker: boolean, fixture: Fixture, available: void }, { safari: Safari, startedWorker: () => Promise<Worker> }>({
  /** Whether the site's `/api/` is the Worker's app, for what's sent and asked again; without, it answers 503 */
  hasWorker: [false, { option: true }],

  // The Worker's app, started for the first test that wants it and stopped after the last
  startedWorker: [async ({}, use) => {
    let started: Promise<Worker> | undefined
    await use(() => started ??= startWorker(process.env.NOTUNH_DIST!))
    ;(await started)?.process.kill()
  }, { scope: "worker" }],

  safari: [async ({}, use) => {
    if (unavailable)
      return use(undefined as never)
    const port = await freePort()
    const driver = spawn(DRIVER, ["-p", String(port)], { stdio: "ignore" })
    // No session to be had is a reason to skip, said to every test
    const session = await expect.poll(() => fetch(`http://127.0.0.1:${port}/status`).then(answer => answer.ok, () => false), "safaridriver answering").toBe(true)
      .then(() => sessionAt(`http://127.0.0.1:${port}`))
      .catch((error: unknown) => void (unavailable = `safaridriver gave no session in the simulator: ${error instanceof Error ? error.message : error}`))
    await use(session?.safari as Safari)
    await session?.close()
    driver.kill()
  }, { scope: "worker", timeout: 120_000 }],

  // After `safari`, which may find there's no session to be had
  available: [async ({ safari }, use, testInfo) => {
    testInfo.skip(unavailable !== undefined, unavailable)
    await use()
  }, { auto: true }],

  fixture: async ({ hasWorker, startedWorker }, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!, { worker: hasWorker ? (await startedWorker()).origin : undefined })
    await use(fixture)
    await fixture.close()
  }
})

export { expect }
