/// <reference types="node" />
// The Worker's app served over HTTP for the browser tests (tests/browser/social.browser.mts), on a fresh in-memory
// database (d1.mts), with the built site in a folder as its assets and a mailer that keeps what it sends, the last of
// which GET /__mail answers, and all of it, oldest first, GET /__mail?all, so a test can read a code the way a person
// reads their inbox, and BUILD_TOKEN, which a test stores what the nightly run would with (finals.browser.mts). The
// edge's cache never has an answer. Prints the port it listens on.
// Run as `node tests/worker/serve.mts <dist>`

import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import type { Env } from "../../worker/env.mts"
import type { Message } from "../../worker/mail.mts"
import { d1 } from "./d1.mts"
import { load, resolve } from "./hooks.mts"

// The Worker imports JSON, WebAssembly and fonts as wrangler bundles them, so Node is taught to before it's loaded
registerHooks({ resolve, load })
const { app } = await import("../../worker/api.mts")

// The edge's cache, which Node hasn't, as one that never has the answer, so the laundry counts the map's home asks
// for are answered from the database each time, and what's put in it after an answer is let go
Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => {} } } })
const context = { waitUntil: (promise: Promise<unknown>) => void promise.catch(() => {}), passThroughOnException: () => {} }

// The Worker's clock, which a test moves on by POST /__clock?by=<ms>, as waiting out a code's resend would, and puts
// right by POST /__clock?to=0, as each test's fixture does as it ends
const started = Date.now
let ahead = 0
Date.now = () => started() + ahead

const dist = process.argv[2]
const mailed: Message[] = []

/** What a test stores as the nightly run would with, the Worker's own secret, which finals.browser.mts says too */
const BUILD_TOKEN = "build-token-for-browser-tests"

const env = {
  DB: d1(),
  BUILD_TOKEN,
  ASSETS: {
    fetch: async (input: RequestInfo | URL) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input)
      return readFile(join(dist, pathname.endsWith("/") ? `${pathname}index.html` : pathname))
        .then(body => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } }), () => new Response("", { status: 404 }))
    }
  },
  EMAIL: { send: async ({ to, subject, text }: Message) => (mailed.push({ to, subject, text }), { messageId: "test" }) }
} as unknown as Env

const server = createServer(async (request, response) => {
  const url = new URL(request.url!, "http://notunh.app")
  if (url.pathname === "/__clock") {
    ahead = url.searchParams.has("to") ? Number(url.searchParams.get("to")) : ahead + Number(url.searchParams.get("by"))
    return response.writeHead(204).end()
  }
  if (url.pathname === "/__mail")
    return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(url.searchParams.has("all") ? mailed : mailed.at(-1) ?? null))
  // A building's photo is fetched from where it's published and made by the Images binding, neither of which is here
  if (url.pathname === "/api/photo")
    return response.writeHead(200, { "content-type": "image/svg+xml" }).end(`<svg xmlns="http://www.w3.org/2000/svg"/>`)
  const chunks: Buffer[] = []
  for await (const chunk of request)
    chunks.push(chunk as Buffer)
  const answer = await app.fetch(new Request(url, {
    method: request.method,
    headers: Object.fromEntries(Object.entries(request.headers).filter(([, value]) => typeof value === "string") as [string, string][]),
    body: chunks.length ? Buffer.concat(chunks) : undefined
  }), env, context as unknown as ExecutionContext)
  response.writeHead(answer.status, Object.fromEntries(answer.headers))
  response.end(Buffer.from(await answer.arrayBuffer()))
})

server.listen(0, "127.0.0.1", () => {
  console.log(`PORT ${(server.address() as AddressInfo).port}`)
})
