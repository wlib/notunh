// The build a page runs and the data it loads, both named in the page's head (manifest.mts). The service worker
// serves the page from its cache, revalidates it behind that, and posts any newer copy here. Newer data is loaded and
// swapped in live, a newer build's with newer code too, as each file is read by its format as it loads
// (src/shared/format.mts): one the code running reads is swapped in, one of a newer version waits for the reload, and
// one that otherwise doesn't fit is tried once and waits too. Newer code only comes in with a reload, which
// lifecycle.mts makes once the page is out of view. The page also asks the worker to revalidate, on coming back into
// view and every REVALIDATE_MS, since a window that never navigates would otherwise never hear of the nightly build.
//
// Every data file is its own slot, a resource (bruh/time) loaded and swapped in on its own (observed.mts), so a file
// that can't load holds no other back. That's sound because what must match is matched within a slot, and the rest
// only meets by stable ids and coordinates:
// - Must match, and is checked or named so: a file with the code reading it (its format: its version and schema);
//   the style with its sprite and fonts (one folder named by their hash, loaded with the manifest naming it); the
//   dining index with its files and the tiles manifest with its folder (each named by its content)
// - May mix: the timetable with the model (stop and route ids), and both with the walk network, gazetteer, places,
//   and tiles (coordinates); the style with the tiles (layer names). A file from another build may say otherwise of
//   the same id, as a route keeping its id through a new path, whose times the model learned on the old one. That's
//   a forecast off until relearned, as it is within one build, never an index misread. A campus layer renamed in
//   the style draws nothing until the tiles of its schema come
// Whatever is derived from several files is derived again from whichever are newest

import { r, watch, type Read, type Write } from "bruh/reactive"
import { type Observed, resource } from "bruh/time"
import { type By, readJson } from "../shared/json.mts"
import { type Generation, buildOf, isOlder, isSameCode, mergedRetain, retainOf } from "./manifest.mts"
import { type Loader, LOADING, jsonOf, loadFile } from "./observed.mts"

const REVALIDATE_MS = 15 * 60_000

const running = buildOf(document.head.outerHTML)
/** The newest build with this page's code announced so far, whose data files a slot made now starts with */
let announced = running
/** The newest build announced so far, whatever its code, whose data files are the ones wanted */
let newest = running
/**
 * Data files of a build whose code isn't the page's, tried once: one that doesn't fit the code running won't on a
 * retry either, and waits for the reload
 */
const once = new Set<string>()

/** Whether a newer build of the page's code is ready, which only a reload brings in */
export const isNewBuild = r(false)

/**
 * A data file the page loads: the URL wanted for it, and the file as a resource of that URL, whose last success is
 * the value swapped in and the URL it came from, kept while a newer one loads or fails. Its value is the file's, or the
 * fallback's until the file first loads
 */
type Slot = {
  wanted: Write<string>,
  file:   Observed<{ url: string, value: unknown }>,
  value:  Read<unknown>
}
const slots = new Map<string, Slot>()
/** Each slot's first load, which pages wait for */
const firstLoads: Promise<void>[] = []
/** Each file's first load, by its name */
const settling = new Map<string, Promise<void>>()

/**
 * Resolves once a file the page loads has loaded the first time, or failed or was late, which `latest` waits for
 * itself but for a file marked data-later: what's kept from such a file's data waits for this, so it's never made
 * from the fallback while the file is on its way
 */
export const settled = (name: string) =>
  settling.get(name) ?? Promise.reject(new Error(`The page loads no data ${name}`))

/**
 * Takes in a newer copy of the page: newer data to load, and newer code to reload for. Its data is loaded whatever
 * its code, though only once where the code differs, as a file that doesn't fit the code running won't on a retry
 * either, and a file of a newer version than the code reads is never tried again (observed.mts). One published before
 * the newest announced, like a message that arrived late, changes nothing. One republished since, as a rollback is,
 * counts as newer however long ago it was built, and its files of older versions are upgraded as they're read
 */
export const receive = (html: string) => {
  const next = buildOf(html)
  if (isOlder(next, newest))
    return
  newest = next
  if (isSameCode(next, running))
    announced = next
  else {
    isNewBuild.value = true
    for (const url of Object.values(next.data))
      once.add(url)
  }
  for (const [name, slot] of slots)
    if (name in next.data)
      slot.wanted.value = next.data[name]
}

/**
 * What this window runs, for the service worker's census: its build with the data files actually loaded, what those
 * ask the cache to retain, and the files still wanted, so a slow one isn't pruned before it's tried again
 */
const loadedOf = (slot: Slot) =>
  slot.file.last.peek()?.value.url

const generation = (): Generation => ({
  build:  { ...running, data: { ...running.data, ...Object.fromEntries([...slots].flatMap(([name, slot]) => {
    const loaded = loadedOf(slot)
    return loaded ? [[name, loaded]] : []
  })) } },
  retain: mergedRetain([
    retainOf({ files: [...slots.values()].flatMap(slot => slot.wanted.peek() === loadedOf(slot) ? [] : [slot.wanted.peek()]) }),
    ...[...slots.values()].map(slot => retainOf(slot.value.peek()))
  ])
})

navigator.serviceWorker?.addEventListener("message", ({ data, ports }) => {
  const { page, census } = Object(data) as { page?: unknown, census?: unknown }
  if (typeof page === "string")
    receive(page)
  else if (census)
    ports[0]?.postMessage(generation())
})
// Messages sent before now, as while the page was loading, were queued until this
navigator.serviceWorker?.startMessages()

const revalidate = () => {
  if (document.visibilityState === "visible")
    navigator.serviceWorker?.controller?.postMessage({ revalidate: location.pathname })
}
setInterval(revalidate, REVALIDATE_MS)
// A first visit's page was served before the worker controlled it, so revalidate once the worker takes over and the
// page has its data. The worker then finds each file in the HTTP cache, where alongside the page it downloaded it again
navigator.serviceWorker?.addEventListener("controllerchange", () => void Promise.all(firstLoads).then(revalidate))
// Nor did the worker see anything else the page loaded until then, as the map's tiles, sprite, and fonts, a day's menu,
// or a term's courses, none of which its head names. So the worker is told each file of the origin the page asked for
// before, once it's in charge, or once it's loaded where it's still loading then, to keep what it keeps of them
if (navigator.serviceWorker && !navigator.serviceWorker.controller) {
  let controlledAt: number | undefined
  const before: string[] = []
  const keep = (paths: string[]) => {
    if (paths.length > 0)
      navigator.serviceWorker.controller?.postMessage({ keep: paths })
  }
  new PerformanceObserver(list => {
    const paths = list.getEntries()
      .filter(({ startTime }) => controlledAt === undefined || startTime < controlledAt)
      .map(({ name }) => new URL(name))
      .filter(url => url.origin === location.origin)
      .map(url => url.pathname + url.search)
    if (controlledAt === undefined)
      before.push(...paths)
    else
      keep(paths)
  }).observe({ type: "resource", buffered: true })
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    controlledAt ??= performance.now()
    keep(before.splice(0))
  })
}
document.addEventListener("visibilitychange", revalidate)

/**
 * How long a page waits for a data file with a fallback before it starts without it, as a file that's late, or never
 * comes, would hold up all the page could do meanwhile; and for any file before it says it hasn't come
 */
export const PATIENCE_MS = 3_000

const missingNow = r<readonly string[]>([])
/**
 * The data files a page started without, by name, as they failed or came too late, until each loads, which the page
 * says while they're tried again. A file of a newer build that fails isn't missing, as the one before it is still there
 */
export const missing: Read<readonly string[]> = missingNow

/**
 * A data file the page's head names, loaded by its format, or a schema its JSON must fit as version 0, or by a loader
 * of its own. It's loaded again whenever a newer build names a newer file, and only swapped in once loaded, so what
 * depends on it never waits. Pages await the first load, so they start with their data, however many tries that
 * takes. With a fallback, they start with that if the first try fails or takes longer than PATIENCE_MS, the file
 * missing meanwhile, and it's swapped in once it loads. A newer build announced meanwhile is loaded instead. A file
 * whose link is marked data-later (Head.tsx) isn't waited for at all: the page starts with its fallback at once, and
 * the file is missing only once it has failed or is late, as any other
 */
export const latest = async <T,>(name: string, by: By<T> | Loader<T> = response => readJson<T>(response), fallback?: () => T): Promise<Read<T>> => {
  const url = announced.data[name]
  if (url === undefined)
    throw new Error(`The page names no data ${name}`)
  const wanted = r(url)
  const deferred = fallback && document.querySelector(`link[data-name="${name}"][data-later]`)
  const initial = deferred ? { value: fallback() } : undefined
  /** The fallback, once the first load has failed or is late */
  const fallen = r<{ value: T }>()
  const fallBack = () => {
    if (fallback && !file.last.peek() && !fallen.peek())
      fallen.value = initial ?? { value: fallback() }
  }
  const load = loadFile(typeof by === "function" ? by : jsonOf(by), error => {
    console.error(error)
    fallBack()
  })
  /** Each file to try once that's been tried, and why it failed, which it fails with again without being asked for */
  const tried = new Map<string, unknown>()
  /** The file last loaded, which wanted again is as it was loaded */
  let had: { url: string, value: unknown } | undefined
  const file: Slot["file"] = resource(wanted, async (url, signal) => {
    if (had?.url === url)
      return had
    if (tried.has(url))
      throw tried.get(url)
    try {
      return had = { url, value: await load(url, signal) }
    }
    catch (error) {
      if (once.has(url) && !signal.aborted)
        tried.set(url, error)
      throw error
    }
  }, LOADING)
  const value = r(() => file.last.value ? file.last.value.value.value as T : (fallen.value ?? initial)?.value)
  slots.set(name, { wanted, file, value })
  const patience = setTimeout(fallBack, PATIENCE_MS)
  const isMissing = r(() => !file.last.value && fallen.value !== undefined)
  watch([isMissing], () => {
    const others = missingNow.peek().filter(other => other !== name)
    missingNow.value = isMissing.value ? [...others, name] : others
  }, { skipFirst: true })
  const loaded = new Promise<void>(resolve => {
    const stop = watch([file.last, fallen], () => {
      if (file.last.peek() || fallen.peek()) {
        clearTimeout(patience)
        resolve()
        stop()
      }
    })
  })
  firstLoads.push(loaded)
  settling.set(name, loaded)
  if (!initial)
    await loaded
  return value as Read<T>
}
