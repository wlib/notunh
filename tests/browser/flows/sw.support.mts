// What the service worker's specs share (sw*.browser.mts, grids/offline.browser.mts, grids/budgets.browser.mts): a page
// once the worker is in charge of it, the release of the copy the worker keeps, a mark that says whether a page has
// reloaded, asking the worker to check for a newer copy as a page does on coming back into view, and a server in
// front of the site's that answers a file it has sent before with 304, as Cloudflare does and the site's server
// doesn't, and counts what it sent, so what a warm visit downloads can be told from what it only asked after

import { createServer } from "node:http"
import { createHash } from "node:crypto"
import type { AddressInfo } from "node:net"
import { expect, type Page } from "@playwright/test"

/** The cache the worker keeps (src/sw/worker.mts) */
export const CACHE = "app-v2"

/** Waits until the service worker is in charge of a page */
export const controlled = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller !== null)

/** The release of the copy of a page the worker keeps, or undefined without one */
export const cachedRelease = (page: Page, path: string) =>
  page.evaluate(async ([path, cache]) => {
    const copy = await (await caches.open(cache)).match(path)
    return copy && (await copy.text()).match(/<meta name="release" content="([^"]*)">/)?.[1]
  }, [path, CACHE])

/** The paths the worker keeps, sorted */
export const cachedPaths = (page: Page) =>
  page.evaluate(async cache => (await (await caches.open(cache)).keys()).map(({ url }) => new URL(url).pathname + new URL(url).search).sort(), CACHE)

/** Waits until what the worker keeps has stopped changing, as once a first visit's staging is done, and gives it */
export const cacheSettled = async (page: Page) => {
  let last = ""
  let paths: string[] = []
  await expect.poll(async () => {
    paths = await cachedPaths(page)
    const now = paths.join()
    const isStill = now === last && paths.length > 0
    last = now
    return isStill
  }, { intervals: [1000], timeout: 30_000 }).toBe(true)
  return paths
}

/** Marks a page's document, so a reload, which makes another, is known by the mark's absence */
export const mark = (page: Page) =>
  page.evaluate(() => void ((window as unknown as { __mark?: boolean }).__mark = true))

/** Whether a page's document is still the one marked: false once it has reloaded, and while it's reloading, unknown */
export const isMarked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mark?: boolean }).__mark === true).catch(() => undefined)

/** Asks the worker to check for a newer copy of a page's page, as the page does on coming back into view */
export const revalidate = (page: Page) =>
  page.evaluate(() => navigator.serviceWorker.controller!.postMessage({ revalidate: location.pathname }))

/** What the server in front sent for a path: its status, and the bytes of its body */
export type Sent = { path: string, status: number, bytes: number }

/**
 * A server in front of the site's, as the origin a browser visits: every GET is the site's own answer, with an ETag
 * of its body, and a 304 with no body where the browser says it has that already. Everything it sent is kept, in
 * order. Routes are no use for this: they turn Chromium's HTTP cache off, and a WebKit page under a worker shows them
 * nothing
 */
export const startValidating = async (site: string) => {
  const sent: Sent[] = []
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request)
        chunks.push(chunk as Buffer)
      const answer = await fetch(site + request.url, {
        method:  request.method,
        headers: Object.fromEntries(Object.entries(request.headers).filter(([name, value]) => typeof value === "string" && !["host", "if-none-match", "if-modified-since"].includes(name)) as [string, string][]),
        body:    chunks.length ? Buffer.concat(chunks) : undefined
      })
      const body = Buffer.from(await answer.arrayBuffer())
      const etag = `"${createHash("sha1").update(body).digest("base64url")}"`
      const headers = { ...Object.fromEntries([...answer.headers].filter(([name]) => !["content-encoding", "transfer-encoding", "content-length", "connection"].includes(name))), etag }
      if (request.method === "GET" && answer.status === 200 && request.headers["if-none-match"] === etag) {
        sent.push({ path, status: 304, bytes: 0 })
        return response.writeHead(304, headers).end()
      }
      sent.push({ path, status: answer.status, bytes: body.length })
      response.writeHead(answer.status, headers).end(body)
    }
    catch {
      response.destroy()
    }
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sent,
    close:  () => new Promise<void>(resolve => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  }
}
