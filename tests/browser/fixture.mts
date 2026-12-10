// A server that serves one release of the built site at a time, as the real origin does across deploys, with the
// headers Cloudflare gives static assets: its own, and the build's _headers over them. It can be told to publish
// another, to go offline, as a phone with no signal sees it, to answer a path with an error, or to send data files
// slowly, as a phone on a poor signal gets them. Given a Worker's origin (tests/worker/serve.mts), it hands the API,
// the pins' pages and the map's to it, as Cloudflare runs the Worker first for those; without one, the API is down.
// A path can also answer a page of HTML, as a captive portal answers everything with its sign-in page, and the map's
// page can be published anew, with its events changed under a new name, its code renamed, or another service worker.
// The releases are made from one build. B renames the dining page's entry chunk and bumps the release, as newer code
// would. C renames the dining index too and changes a hall's name in it, as newer data would. D is C with a service
// worker of other bytes, as a release changing the worker itself would be. R is A published again after them all, as
// rolling back to it is (scripts/republish.mts). F is C with its dining index of a newer version than the code built
// reads (src/shared/format.mts), as a release that changes what the index means would be.
//
// H is the release production served before pages named their data, with its own worker (app-v1): the home and
// dining pages and what they name of commit 061f33e's build, as `git worktree add` of that commit, `npm ci`, and
// `vite build` made it with tests/fixtures/data/ as its data, kept in release-061f33e/. Its dining files are the
// fixtures'

import { createServer } from "node:http"
import { spawn, type ChildProcess } from "node:child_process"
import { readFileSync, existsSync, globSync, mkdirSync } from "node:fs"
import { join, extname } from "node:path"
import type { AddressInfo } from "node:net"
import { test, type BrowserContext, type Page } from "@playwright/test"
import { type Decided, type Sent as Proposed, decide } from "bruh/propose"
import { type Command, type Watches, commanded } from "../../src/reminders/watch.mts"
import { republished } from "../../scripts/republish.mts"

export const RELEASES = ["A", "B", "C", "D", "R", "H", "F"] as const

const HISTORICAL = new URL("release-061f33e/", import.meta.url).pathname
const DINING_FIXTURES = new URL("../fixtures/data/public/", import.meta.url).pathname

/** How release C renames the first dining hall, so a page showing it has shown C's data */
export const HALL_SUFFIX = " (C)"
export type ReleaseName = typeof RELEASES[number]

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js":   "text/javascript",
  ".css":  "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg":  "image/svg+xml",
  ".png":  "image/png",
  ".pbf":  "application/x-protobuf"
}

const USAGE_ORIGIN = /(<meta name="usage-origin" content=")[^"]*"/

/** What Cloudflare answers any static asset with, short of a page's own headers and the build's _headers */
const CACHE_CONTROL = "public, max-age=0, must-revalidate"

/** The headers the build's _headers file gives each path pattern, of which every match applies */
const headerRules = (dist: string) => {
  const rules: { path: RegExp, headers: Record<string, string> }[] = []
  const file = join(dist, "_headers")
  for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : [])
    if (/^\s+\S/.test(line)) {
      const [, name, value] = line.match(/^\s+([^:]+):\s*(.*)$/)!
      rules.at(-1)!.headers[name.toLowerCase()] = value
    }
    else if (line.trim() && !line.startsWith("#"))
      rules.push({ path: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`), headers: {} })
  return (pathname: string) => Object.assign({}, ...rules.filter(({ path }) => path.test(pathname)).map(({ headers }) => headers))
}

/** The page a path is served by, as the Worker serves them: each laundry room's is the laundry page, each of the map's pages the map */
const pageFileOf = (pathname: string) => {
  const page = pathname.startsWith("/laundry/") ? "/laundry/" : pathname.startsWith("/map/") ? "/map/" : pathname
  return page.endsWith("/") ? `${page}index.html` : undefined
}

/**
 * Whether the Worker answers a path before the assets: the API, each pin's page and each of the map's, but not the pin
 * page or the map itself (run_worker_first in wrangler.jsonc). Without a Worker, a map's page is the map, as the Worker
 * answers one it can't preview
 */
const isWorkerFirst = (pathname: string, hasWorker: boolean) =>
  pathname.startsWith("/api/") || /^\/p\/.+/.test(pathname) || hasWorker && /^\/map\/.+/.test(pathname)

type Release = { pages: Map<string, string>, files: Map<string, Buffer> }

const releaseAt = (name: ReleaseName) =>
  `2026-10-${18 + RELEASES.indexOf(name)}T08:00:00.000Z`

/** Every file under a folder, by its path from the origin */
const filesUnder = (folder: string, pattern = "**/*") =>
  new Map(globSync(pattern, { cwd: folder, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name)
    return [`/${path.slice(folder.length)}`, readFileSync(path)]
  }))

/** The releases, made from the build: a page's HTML and the files only that release has, over the build's own */
const deriveReleases = (dist: string): Record<ReleaseName, Release> => {
  const html = readFileSync(join(dist, "dining/index.html"), "utf8")
  const withRelease = (html: string, name: ReleaseName) =>
    html.replace(/<meta name="release" content="[^"]*">/, `<meta name="release" content="${releaseAt(name)}">`)
  const entry = html.match(/src="(\/assets\/dining\/index-[\w-]+\.js)"/)![1]
  const index = html.match(/href="(\/assets\/menus-[\w-]+\.json)"/)![1]
  const renamed = (path: string, hash: string) => path.replace(/-[\w-]+(\.\w+)$/, `-${hash}$1`)
  const entryB = renamed(entry, "BBBBBBBB")
  const indexC = renamed(index, "CCCCCCCC")
  const menus = JSON.parse(readFileSync(join(dist, index), "utf8"))
  menus.halls[0].name += HALL_SUFFIX
  const pageC = withRelease(html.replace(entry, entryB).replace(index, indexC), "C")
  const filesC: [string, Buffer][] = [[entryB, readFileSync(join(dist, entry))], [indexC, Buffer.from(JSON.stringify(menus))]]
  const indexF = renamed(index, "FFFFFFFF")
  return {
    A: { pages: new Map([["/dining/index.html", withRelease(html, "A")]]), files: new Map() },
    B: { pages: new Map([["/dining/index.html", withRelease(html.replace(entry, entryB), "B")]]), files: new Map([[entryB, readFileSync(join(dist, entry))]]) },
    C: { pages: new Map([["/dining/index.html", pageC]]), files: new Map(filesC) },
    D: { pages: new Map([["/dining/index.html", withRelease(pageC, "D")]]), files: new Map([...filesC, ["/sw.js", Buffer.concat([Buffer.from("// Release D\n"), readFileSync(join(dist, "sw.js"))])]]) },
    R: { pages: new Map([["/dining/index.html", republished(withRelease(html, "A"), new Date(releaseAt("R")))]]), files: new Map() },
    F: {
      pages: new Map([["/dining/index.html", withRelease(html.replace(entry, entryB).replace(index, indexF), "F")]]),
      files: new Map([[entryB, readFileSync(join(dist, entry))], [indexF, Buffer.from(JSON.stringify({ ...menus, version: 1 }))]])
    },
    H: {
      pages: new Map(["/index.html", "/dining/index.html"].map(page => [page, readFileSync(join(HISTORICAL, page), "utf8")])),
      files: new Map([...filesUnder(HISTORICAL), ...filesUnder(DINING_FIXTURES, "data/dining/*")])
    }
  }
}

/** Serves the build, standing in for notunh.app if asked, as the origin usage stats are sent from (src/shell/Head.tsx) */
export const startFixture = async (dist: string, { isUsageOrigin = false, worker }: { isUsageOrigin?: boolean, worker?: string } = {}) => {
  const releases = deriveReleases(dist)
  const headersOf = headerRules(dist)
  let published: ReleaseName = "A"
  let isOffline = false
  let dataDelay = 0
  let origin = ""
  const statuses = new Map<string, number>()
  /** The paths answered with a page of HTML instead of what's there */
  const portals = new Map<string, string>()
  /** The paths answered with other JSON than what's there */
  // With no Worker, the pins are answered as one with none to list answers them: unanswered, every home would say
  // students' events couldn't load a few seconds in, moving whatever a spec was about to tap or had measured, which
  // WebKit specs lost taps and scrolls to. A spec of the pins failing says so itself (`setStatus`, or a route)
  const answers = new Map<string, unknown>(worker ? [] : [["/api/pinsFrom", []]])
  /** The paths held unanswered, as an upstream that's hung holds them, each with the requests it's holding */
  const stalls = new Map<string, (() => void)[]>()
  /** The map's page published over the release's own, and the files only it has */
  const mapRelease: Release = { pages: new Map(), files: new Map() }
  let mapReleases = 0
  /** Every path asked for, in order */
  const requests: string[] = []
  /** Every path handed to the Worker whose request was cancelled, or which the Worker never answered, in order */
  const cancelled: string[] = []

  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url!, "http://localhost")
    const control = pathname.match(/^\/__(publish|offline|online|status|delay)(?:\/(.*))?$/)
    if (control) {
      const [, command, argument = ""] = control
      if (command === "publish")
        published = argument as ReleaseName
      else if (command === "offline" || command === "online")
        isOffline = command === "offline"
      else if (command === "delay")
        dataDelay = +argument
      else {
        // A code of 0 takes the path's error back
        const [code, ...path] = argument.split("/").reverse()
        if (+code)
          statuses.set(`/${path.reverse().join("/")}`, +code)
        else
          statuses.delete(`/${path.reverse().join("/")}`)
      }
      return response.writeHead(204).end()
    }
    requests.push(pathname)
    if (isOffline)
      return request.socket.destroy()
    if (statuses.has(pathname))
      return response.writeHead(statuses.get(pathname)!).end()
    if (stalls.has(pathname))
      await new Promise<void>(resolve => stalls.get(pathname)!.push(resolve))
    if (portals.has(pathname))
      return response.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-store" }).end(portals.get(pathname))
    if (answers.has(pathname))
      return response.writeHead(200, { "content-type": TYPES[".json"], "cache-control": "no-store" }).end(JSON.stringify(answers.get(pathname)))
    if (isWorkerFirst(pathname, worker !== undefined)) {
      if (!worker)
        return response.writeHead(503).end()
      // A browser that cancels what it was sending, as a reload mid-POST does, ends the reading with an error, and a
      // Worker that's gone ends the asking with one: either is that request's alone, never the server's
      try {
        const chunks: Buffer[] = []
        for await (const chunk of request)
          chunks.push(chunk as Buffer)
        const answer = await fetch(worker + request.url, {
          method: request.method,
          headers: Object.fromEntries(Object.entries(request.headers).filter(([name, value]) => typeof value === "string" && name !== "host") as [string, string][]),
          body: chunks.length ? Buffer.concat(chunks) : undefined
        })
        response.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => !["content-encoding", "transfer-encoding", "content-length"].includes(name))))
        return response.end(Buffer.from(await answer.arrayBuffer()))
      }
      catch {
        cancelled.push(pathname)
        return response.headersSent ? response.destroy() : response.writeHead(502).end()
      }
    }

    const release = releases[published]
    const file = pageFileOf(pathname)
    const headers = { "content-type": TYPES[extname(file ?? pathname)] ?? "application/octet-stream", "cache-control": file || pathname === "/sw.js" ? "no-cache" : CACHE_CONTROL, ...file ? {} : headersOf(pathname) }
    // A file's path as it's named on disk, as a URL escapes its spaces, like the style's "Noto Sans Regular" fonts
    const path = join(dist, file ?? decodeURIComponent(pathname))
    // The map's page published anew, and its files, come before the release's own
    const found = file && (mapRelease.pages.get(file) ?? release.pages.get(file)) || mapRelease.files.get(pathname) || release.files.get(pathname) || (existsSync(path) && path.startsWith(dist) ? readFileSync(path) : undefined)
    const body = file && found && isUsageOrigin ? found.toString().replace(USAGE_ORIGIN, `$1${origin}"`) : found
    if (body === undefined)
      return response.writeHead(404).end("Not found")
    setTimeout(() => response.writeHead(200, headers).end(body), pathname.endsWith(".json") ? dataDelay : 0)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  origin = `http://127.0.0.1:${port}`
  const tell = (path: string) => fetch(origin + path, { method: "POST" }).then(() => {})
  const mapPage = readFileSync(join(dist, "map/index.html"), "utf8")
  return {
    origin,
    requests,
    cancelled,
    publish:    (name: ReleaseName) => tell(`/__publish/${name}`),
    setOffline: (offline: boolean) => tell(offline ? "/__offline" : "/__online"),
    /** Answers a path with an error, until `clearStatus` */
    setStatus:  (path: string, code: number) => tell(`/__status${path}/${code}`),
    clearStatus: (path: string) => tell(`/__status${path}/0`),
    /** Answers a path with a page of HTML, as a captive portal answers with its sign-in page, or as it was for none */
    setPortal:  (path: string, html?: string) => void (html === undefined ? portals.delete(path) : portals.set(path, html)),
    /** Answers a path with this JSON in place of what's there, as an upstream answering in an odd shape, or as it was for none */
    setJson:    (path: string, json?: unknown) => void (json === undefined ? answers.delete(path) : answers.set(path, json)),
    /**
     * Holds every request for a path unanswered, as an upstream that's hung, until told it's stalled no more, when what
     * it held is answered as anything else is then
     */
    setStall:   (path: string, isStalled = true) => {
      if (isStalled)
        return void (stalls.has(path) || stalls.set(path, []))
      const held = stalls.get(path) ?? []
      stalls.delete(path)
      held.forEach(release => release())
    },
    /**
     * Publishes the map's page anew, as a later release than any before it: its events as `events` changes them, under
     * a new name, as newer data would be; its entry chunk under a new name, as newer code would be; and a service
     * worker of other bytes. With nothing asked, the map's page is the build's again. Gives the release published
     */
    publishMap: ({ events, code = false, worker: isNewWorker = false }: { events?: (data: { fetched: number, events: Record<string, unknown>[] }) => unknown, code?: boolean, worker?: boolean } = {}) => {
      mapRelease.pages.clear()
      mapRelease.files.clear()
      if (!events && !code && !isNewWorker)
        return undefined
      const n = ++mapReleases
      const renamed = (path: string) => path.replace(/-[\w-]+(\.\w+)$/, `-MAPRELEASE${n}$1`)
      // Later than the build and than the last one published, however soon after
      const release = new Date(Date.now() + n).toISOString()
      let page = mapPage.replace(/<meta name="release" content="[^"]*">/, `<meta name="release" content="${release}">`)
      if (events) {
        const named = mapPage.match(/href="(\/assets\/events-[\w-]+\.json)"/)![1]
        page = page.replace(named, renamed(named))
        mapRelease.files.set(renamed(named), Buffer.from(JSON.stringify(events(JSON.parse(readFileSync(join(dist, named), "utf8"))))))
      }
      if (code) {
        const entry = mapPage.match(/src="(\/assets\/map\/index-[\w-]+\.js)"/)![1]
        page = page.replace(entry, renamed(entry))
        mapRelease.files.set(renamed(entry), readFileSync(join(dist, entry)))
      }
      if (isNewWorker)
        mapRelease.files.set("/sw.js", Buffer.concat([Buffer.from(`// Map release ${n}\n`), readFileSync(join(dist, "sw.js"))]))
      mapRelease.pages.set("/map/index.html", page)
      return release
    },
    /** Sends every data file this many milliseconds late */
    setDelay:   (ms: number) => tell(`/__delay/${ms}`),
    /** What a release's dining page names, by its HTML */
    pageOf:     (name: ReleaseName) => releases[name].pages.get("/dining/index.html")!,
    close:      () => new Promise<void>(resolve => {
      // What's held is let go, so no request holds the server open
      for (const held of stalls.values())
        held.forEach(release => release())
      stalls.clear()
      server.close(() => resolve())
    })
  }
}

export type Fixture = Awaited<ReturnType<typeof startFixture>>

/**
 * A page of the site, with the usage question answered no before it loads, as a browser answers it once, so no test
 * races the prompt (src/shell/usage.tsx remembers the answer in localStorage)
 */
export const open = async (page: Page, origin: string, path = "/map/") => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("usage", JSON.stringify("no"))
    }
    catch {}
  })
  await page.goto(origin + path)
}

/** Where screenshots go, when they're wanted */
export const SHOTS = process.env.NOTUNH_SHOTS
if (SHOTS)
  mkdirSync(SHOTS, { recursive: true })

/** A screenshot of the page, by name and browser, in NOTUNH_SHOTS when it's set */
export const shoot = (page: Page, name: string) =>
  SHOTS ? page.screenshot({ path: join(SHOTS, `${name}-${test.info().project.name}.png`) }) : Promise.resolve()

/** The Worker, and each host it asked for and was refused (tests/worker/guard.mts), in order */
export type Worker = { origin: string, process: ChildProcess, refused: string[] }

/**
 * The Worker's app served from Node (tests/worker/serve.mts), once it says its port, behind the guard that refuses
 * whatever it asks of anywhere but this machine (tests/worker/guard.mts)
 */
export const startWorker = (dist: string) =>
  new Promise<Worker>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", join(import.meta.dirname, "../worker/guard.mts"), join(import.meta.dirname, "../worker/serve.mts"), dist], { stdio: ["ignore", "pipe", "pipe"] })
    const refused: string[] = []
    child.stderr.on("data", (chunk: Buffer) => {
      refused.push(...[...chunk.toString().matchAll(/^\[guard\] refused (\S+)$/gm)].map(([, host]) => host))
      process.stderr.write(chunk)
    })
    child.stdout.on("data", (chunk: Buffer) => {
      const port = chunk.toString().match(/PORT (\d+)/)?.[1]
      if (port)
        resolve({ origin: `http://127.0.0.1:${port}`, process: child, refused })
    })
    child.on("exit", code => reject(new Error(`The Worker exited with ${code}`)))
  })

/** A key of your things as the page keeps it (src/shell/sync.mts): its latest write, sent or still to send, or null */
export const synced = (page: Page, key: string) =>
  page.evaluate(async key => {
    type Kept = { document: { entries: Record<string, { value: unknown } | undefined> } }
    const kept = await (await (await caches.open("reminders-v1")).match("/prefs.json"))?.json() as Kept | undefined
    return kept?.document.entries[key]?.value ?? null
  }, key)

/** A VAPID public key for the stubbed Worker to give, which no push service will ever be asked with */
const PUSH_KEY = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"

/** A watch set or cancelled with the stubbed Worker: which, the reminder it's of, what it was set with, and the device's credential */
export type Commanded = { name: "set" | "cancel", id: string, body?: { subscription: unknown, watch: Record<string, unknown> }, secret?: string }

/**
 * Pushes as a phone has them, which headless browsers haven't: notifications allowed, off (localStorage
 * `test-permission` set to "denied"), or, as iPhone's Safari outside the Home Screen app, no PushManager at all
 * (`test-push` set to "install"); a subscription while they're allowed; and the Worker's key and the device's
 * Reminders object, taking every watch it's told, each once, as bruh/propose's `decide` does, and forgetting the
 * device when asked. What it decided is recorded
 */
export const stubReminders = async (context: BrowserContext) => {
  await context.addInitScript(() => {
    const permission = () => localStorage.getItem("test-permission") ?? "granted"
    if (localStorage.getItem("test-push") === "install") {
      const scope = window as { PushManager?: unknown, Notification?: unknown }
      delete scope.PushManager
      delete scope.Notification
      Object.defineProperty(navigator, "standalone", { value: false })
      return
    }
    Object.defineProperty(Notification, "permission", { get: permission })
    const subscription = {
      toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/stub", keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6", auth: "BTBZMqHH6r4Tts7J_aSIgg" } })
    } as unknown as PushSubscription
    PushManager.prototype.subscribe = async () => {
      if (permission() !== "granted")
        throw new DOMException("Permission denied", "NotAllowedError")
      return subscription
    }
    PushManager.prototype.getSubscription = async () => permission() === "granted" ? subscription : null
  })
  const sent: Commanded[] = []
  await context.route("**/api/pushKey", route => route.fulfill({ json: { key: PUSH_KEY } }))
  // A cookie that keeps no device, so the phone makes its own, as it never does where the Worker can't say
  await context.route("**/api/session", route => route.fulfill({ status: 204 }))
  let object: Decided<Watches> = { state: {}, v: Date.now(), proposers: {} }
  await context.route("**/api/reminders", async route => {
    const [proposed, subscription] = route.request().postDataJSON() as [Proposed<Command>, unknown]
    const secret = route.request().headers().authorization
    const { decided, answer, accepted } = decide(object, secret?.match(/^Bearer ([\w-]+)\./)?.[1] ?? "", proposed, (watches: Watches, command: Command) => ({ state: commanded(watches, command) }), { pending: 32, bytes: 4096 })
    object = decided
    for (const command of accepted)
      sent.push(command.kind === "set"
        ? { name: "set", id: command.id, body: { subscription, watch: command.watch }, secret }
        : { name: "cancel", id: command.id, secret })
    await route.fulfill({ json: answer })
  })
  await context.route("**/api/forgetDevice", async route => {
    object = { state: {}, v: Date.now(), proposers: {} }
    await route.fulfill({ status: 204 })
  })
  return { sent, watches: () => object.state }
}
