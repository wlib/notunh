// A browser's storage for the reminders' tests: Cache Storage, Web Locks and BroadcastChannel in memory, which every
// tab and the service worker of a test share, as the phone's do, and which can be made to fail, as in private browsing
// or when full

import { getOrCreate } from "../../src/shared/group.mts"

export const browserStorage = () => {
  const caches = new Map<string, Map<string, { body: string, type: string }>>()
  let isFailing = false
  /** Told of each entry written, once it's written */
  let written: (cache: string, key: string, body: string) => void = () => {}
  const cacheOf = (name: string, entries: Map<string, { body: string, type: string }>) => ({
    match: async (key: string) => {
      if (isFailing)
        throw new DOMException("The cache can't be read", "InvalidStateError")
      const hit = entries.get(key)
      return hit && new Response(hit.body, { headers: { "content-type": hit.type } })
    },
    put: async (key: string, response: Response) => {
      const body = await response.text()
      if (isFailing)
        throw new DOMException("The quota has been exceeded", "QuotaExceededError")
      entries.set(key, { body, type: response.headers.get("content-type") ?? "" })
      written(name, key, body)
    }
  })
  // Each lock's holders, one after another in the order they asked, with or without options
  const queues = new Map<string, Promise<unknown>>()
  const locks = {
    request: <T,>(name: string, options: object | (() => Promise<T>), run?: () => Promise<T>) => {
      const held = typeof options === "function" ? options as () => Promise<T> : run!
      const next = (queues.get(name) ?? Promise.resolve()).then(held)
      queues.set(name, next.catch(() => {}))
      return next
    }
  }
  // Each channel of a name hears what every other one of it posts, a task later, as across contexts
  const channels = new Map<string, Set<EventTarget>>()
  class BroadcastChannel extends EventTarget {
    readonly name: string
    constructor(name: string) {
      super()
      this.name = name
      getOrCreate(channels, name, () => new Set()).add(this)
    }
    postMessage(data: unknown) {
      for (const other of channels.get(this.name) ?? [])
        if (other !== this)
          setTimeout(() => other.dispatchEvent(new MessageEvent("message", { data })))
    }
    close() {
      channels.get(this.name)?.delete(this)
    }
  }
  return {
    caches:     { open: async (name: string) => cacheOf(name, getOrCreate(caches, name, () => new Map())), has: async (name: string) => caches.has(name) },
    locks,
    BroadcastChannel,
    setFailing: (failing: boolean) => isFailing = failing,
    /** Hears each entry written, as it's written */
    onWritten:  (hear: typeof written) => written = hear,
    /** What a cache holds, by key, parsed where it's JSON and as text where it isn't */
    entriesOf:  (name: string) => new Map([...caches.get(name) ?? []].map(([key, { body }]): [string, unknown] => {
      try {
        return [key, JSON.parse(body)]
      }
      catch {
        return [key, body]
      }
    })),
    /** Puts something in a cache as it is, as an older version of the app kept it */
    put:        (name: string, key: string, value: unknown) => void getOrCreate(caches, name, () => new Map()).set(key, { body: JSON.stringify(value), type: "application/json" })
  }
}
