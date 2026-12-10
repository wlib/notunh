// One fake page for every test of what runs in one. It has a document whose visibility changes, with a head naming
// its data, a window that says when it's back from the back-forward cache, a reload to watch for, localStorage and
// sessionStorage in Maps, and Cache Storage and BroadcastChannel in memory, with Web Locks for a navigator of the test's own
// (tests/reminders/browser.mts). Timers and the clock are faked, so a page's modules can be imported afresh at any moment

import { vi } from "vitest"
import { browserStorage } from "../reminders/browser.mts"

export const RELEASE = "2026-10-18T08:00:00.000Z"

/** A page's head, as the build writes it, with its release, its code, and the data files it names */
export const headOf = (data: Record<string, string>, code = ["/assets/index-AAAAAAAA.js"], release = RELEASE) =>
  `<head><meta name="release" content="${release}">${code.map(src => `<script type="module" crossorigin src="${src}"></script>`).join("")}` +
  `${Object.entries(data).map(([name, href]) => `<link rel="data" href="${href}" data-name="${name}">`).join("")}</head>`

/** Stubs a page's globals as loaded at a time, before its modules are imported, which this makes import afresh */
export const fakePage = ({ at, visibilityState = "visible", navigation = "navigate", saved = {}, session = {}, data = {}, code }: {
  at:               number,
  visibilityState?: DocumentVisibilityState,
  /** How the page came to load: opened at an address, or reloaded */
  navigation?:      NavigationTimingType,
  /** What localStorage holds, by key, as it's stored */
  saved?:           Record<string, string>,
  /** What sessionStorage holds, by key, as it's stored: nothing for a page opened anew, what the tab's last page left for a reload */
  session?:         Record<string, string>,
  /** The data files the page's head names, by name, and its code */
  data?:            Record<string, string>,
  code?:            string[]
}) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] })
  vi.setSystemTime(at)
  // Its head names its data but hasn't started fetching any (observed.mts), so every load fetches
  const page = Object.assign(new EventTarget(), { visibilityState, head: { outerHTML: headOf(data, code) }, querySelector: () => null })
  const window = new EventTarget()
  const reload = vi.fn()
  const storage = new Map(Object.entries(saved))
  const sessionStorage = new Map(Object.entries(session))
  const { caches, locks, BroadcastChannel, entriesOf } = browserStorage()
  vi.stubGlobal("caches", caches)
  vi.stubGlobal("BroadcastChannel", BroadcastChannel)
  vi.stubGlobal("document", page)
  vi.stubGlobal("addEventListener", window.addEventListener.bind(window))
  vi.stubGlobal("removeEventListener", window.removeEventListener.bind(window))
  vi.stubGlobal("location", { reload })
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value)
  })
  vi.spyOn(performance, "getEntriesByType").mockImplementation(type => type === "navigation" ? [{ type: navigation } as PerformanceNavigationTiming] : [])
  vi.stubGlobal("sessionStorage", {
    getItem:    (key: string) => sessionStorage.get(key) ?? null,
    setItem:    (key: string, value: string) => void sessionStorage.set(key, value),
    removeItem: (key: string) => void sessionStorage.delete(key)
  })
  vi.resetModules()
  return {
    reload,
    storage,
    sessionStorage,
    locks,
    /** What Cache Storage holds, parsed, by cache and key */
    cached: (cache: string, key: string) => entriesOf(cache).get(key),
    setVisibility: (state: DocumentVisibilityState) => {
      page.visibilityState = state
      page.dispatchEvent(new Event("visibilitychange"))
    },
    /** Back from the back-forward cache with only pageshow to say so */
    restore: () => {
      page.visibilityState = "visible"
      window.dispatchEvent(new Event("pageshow"))
    }
  }
}

/** Real timers and globals again, for afterEach */
export const leavePage = () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
}
