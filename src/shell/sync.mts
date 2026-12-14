// Your things, kept for you by the Worker as well as here (src/shared/sync.mts, docs/storage.md): one document in
// Cache Storage (bruh/kept), which every tab of the browser shares, edits under one lock, and hears the others'
// commits of. It holds a device's copy of your things (bruh/merge, as src/shared/sync.mts merges them): each key's
// latest entry, a list's with each item's mark, and the keys written here since the Worker last took them, and it's a
// replica of what the Worker keeps (bruh/replica). A write is stamped by this browser, never earlier than what it
// replaces, a list's items it changed marked later than every mark heard here, shown at once, and sent a moment after
// the last of a few writes. Exchanges with the Worker's `state` procedure go one at a time, with writes made meanwhile
// in the next, as this device, by the id and secret it keeps (src/reminders/browser/store.mts). Where storage lost
// them, they're taken back from the cookie the Worker keeps them in, and a device that has neither and nothing to send
// makes nothing on the Worker. Every page syncs as it loads, on coming back online, and on coming back to the page.
// Offline, or with the Worker down, everything is still read and written here, and sent again on a backoff while
// online, and the next time. Where storage itself fails, writes still show for as long as the page lasts (the
// document is relaxed: what merges loses nothing by having been apart), and are sent and stored once it works again,
// as the device they're sent as is only ever what's stored (strict, in store.mts). Where it loses them without a word,
// as Safari's does for a store that isn't kept with no service worker active, the page goes on from what it last
// stored, so the same holds, and says the browser isn't keeping them (`isForgetting`). What a browser kept before its
// things were one document, a key each in localStorage and a stamp of each in `sync`, is made the document the first
// time it's read. Each value says its format's version (src/shared/format.mts) and is kept as it came, so what newer
// code wrote is held whole here without being read, and never written over by a page whose code is older

import { type Read, r } from "bruh/reactive"
import { type Store, inCache, kept } from "bruh/kept"
import { withOptions } from "bruh/rpc"
import { type Device as Things, merging } from "bruh/merge"
import { replica } from "bruh/replica"
import { type Entries, type Key, SYNCED, absorbedByVersion, batchesOf, isSynced, takenByVersion, written } from "../shared/sync.mts"
import { type Format, format, read, readKept, versionOf } from "../shared/format.mts"
import { randomBase64Url } from "../shared/base64url.mts"
import { CACHE, device, deviceKept, recovered } from "../reminders/browser/store.mts"
import { api } from "#api"

/** Where the document is kept: an entry of the cache the reminders are kept in, which every version's service worker leaves alone */
export const PREFS = "/prefs.json"

/** ms after a write before it's sent, so a few in a row go together */
const SETTLE_MS = 1000
/** ms an exchange may take before it's given up on */
const EXCHANGE_MS = 15_000

const parsed = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? "null")
  }
  catch {
    return null
  }
}

/**
 * The document a browser's things make as every version before kept them: each key's value under its own name in
 * localStorage, and in `sync` each key's stamp and the keys still to send. A browser that kept things before it
 * synced has every one sent, stamped at 0, so anything written since on another device wins over them. The stamps
 * stay as they were made; this browser's writes from now on are made under an id of their own, so a page of
 * before, still open and still sending as itself, is another device to the Worker, and the two can't be mistaken
 * for one writing out of order. A synced key a page of before cleared is a write of null, sent as any other. Nothing
 * kept before, or storage that can't be read, is an empty document
 */
export const fromBefore = (storage: Pick<Storage, "getItem">, by = randomBase64Url(12)): Things => {
  try {
    const found = Object(parsed(storage.getItem("sync"))) as { by?: unknown, stamps?: Record<string, { at?: unknown, by?: unknown } | undefined>, pending?: unknown }
    const hasSynced = typeof found.by === "string"
    const entries = Object.fromEntries(SYNCED.flatMap(key => {
      const text = storage.getItem(key)
      const value = parsed(text)
      const { at, by: writer } = (hasSynced ? found.stamps?.[key] : { at: 0, by }) ?? {}
      // A synced key kept as null was cleared, a write like any other; one never synced is only empty
      const isKept = text !== null && (value !== null || hasSynced)
      return isKept && typeof at === "number" && typeof writer === "string" ? [[key, { value, at, by: writer }]] : []
    }))
    const pending = hasSynced ? (Array.isArray(found.pending) ? found.pending : []).filter(isSynced) : SYNCED
    return { by, entries, unsent: pending.filter(key => Object.hasOwn(entries, key)) }
  }
  catch {
    return { by, entries: {}, unsent: [] }
  }
}

/**
 * What a page of before still open in this browser has written since: each key it has still to send, taken in as
 * that page's own write, stamps and all, where it's newer than what's here (as the Worker takes writes in,
 * `absorbedByVersion`, this browser standing in for it, so one of an older version than what's here is never taken),
 * and so sent from here, as that page can no longer send since this version took its device. Heard again, it changes
 * nothing
 */
export const olderWrites = (things: Things, storage: Pick<Storage, "getItem">): Things => {
  const before = fromBefore(storage, things.by)
  const theirs = Object.fromEntries(before.unsent.flatMap(key => before.entries[key].by === things.by ? [] : [[key, before.entries[key]]]))
  const entries = absorbedByVersion(things.entries, theirs, Date.now())
  const changed = Object.keys(entries).filter(key => entries[key] !== things.entries[key])
  return changed.length ? { ...things, entries, unsent: [...new Set([...things.unsent, ...changed])] } : things
}

/** Whether this browser has lost your things it was given to keep, and so keeps them only while the page lasts */
const forgetting = r(false)
export const isForgetting: Read<boolean> = forgetting

/**
 * A store read as this page last read or wrote it where it then finds nothing, as Safari's Cache Storage does for a
 * store that isn't kept with no service worker active: a write resolves, and the next read finds nothing. Nothing
 * found after something was is a loss, never a first time, so it isn't made anew from what was kept before (bruh's
 * `kept` would, undoing every write since the page loaded), and it's said once
 */
const remembering = (store: Store): Store => {
  let last: unknown
  return {
    ...store,
    read: async () => {
      const stored = await store.read()
      if (stored !== undefined)
        return last = stored
      if (last !== undefined && !forgetting.peek()) {
        forgetting.value = true
        console.warn("This browser lost your things it was given to keep, so they're kept only while the page lasts")
      }
      return last
    },
    write: async stored => {
      await store.write(stored)
      last = stored
    }
  }
}

/** Your things as this browser has them: each key's entry, and the keys still to send */
export const things = kept<Things>(remembering(inCache({ cache: CACHE, key: PREFS })), { version: 1, initial: () => fromBefore(localStorage), durability: "relaxed" })

/**
 * Your things as the Worker keeps them, with what's written here and not yet taken over them. Each exchange sends what
 * was written here since the Worker last took it, with this browser's clock as it asks, so the Worker can tell how far
 * ahead it runs, and takes in all it keeps by version first (takenByVersion), but for what's been written again
 * meanwhile, which stays to send. Asked as this device: made where there's anything to send, else as kept or taken
 * back from its cookie, and not at all without. Tabs may exchange at once, as the Worker orders a device's writes by
 * the device's own stamps
 */
export const prefs = replica({ ...merging, taken: (things: Things, answer: Entries, sent?: Entries) => takenByVersion(things, sent ?? {}, answer) }, {
  kept:    things,
  wait:    SETTLE_MS,
  timeout: EXCHANGE_MS,
  send:    async (sent, signal) => {
    if (!await (Object.keys(sent).length ? device() : deviceKept().then(kept => kept ?? recovered())))
      return {}
    // A list too long for one request goes in parts, one after another, and the last answer says all that's kept
    let answer: Entries = {}
    for (const batch of batchesOf(sent))
      answer = await withOptions(api, { signal }).state(batch, Date.now())
    return answer
  }
})

/** Exchanges with the Worker now, resolving once it's done, whether or not it could */
export const sync = () =>
  prefs.sync()

/** A key of yours: its value as shown, which follows every tab's writes and the Worker's, and an edit of it */
export type Synced<T> = Read<T> & {
  /**
   * Writes `f` of the key as stored now, inside the document's lock, so edits in a row, as taps are, each start from
   * what the one before left. It's stamped and synced a moment after, unless it's what's there already as this code
   * reads it. Where newer code kept the key, `f` is of what this page shows, and what it makes is shown here alone.
   * @returns what's shown once it's made; where it can't be, it's warned of and nothing changes
   */
  edit(f: (stored: T) => T): Promise<T>
}

/**
 * A key of yours, read by a format that reads anything, or by a function that does, which is a format of version 0,
 * from what's stored, which may be anything, and written as `write` makes it JSON, only by `edit`, so reading is
 * never a write of its own. What newer code kept, here or on another of your devices, reads as nothing kept the first
 * time and is never written over: what's shown is then this page's alone, neither kept nor sent, until code that
 * reads what's there runs
 */
export const synced = <T,>(key: Key, by: Format<T> | ((stored: unknown) => T), write: (value: T) => unknown = value => value): Synced<T> => {
  const known = typeof by === "function" ? format(by) : by
  const json = (value: T) => JSON.stringify(write(value))
  /** What this page wrote where newer code kept the key, shown here but neither kept nor sent */
  const own = r<{ value: T }>()
  /** What was shown last, which goes on being shown where newer code kept the key since */
  let shown = readKept(known, null)
  const value = r(() => {
    const stored = prefs.value.value?.[key]?.value ?? null
    return shown = "newer" in read(known, stored) ? own.value?.value ?? shown : readKept(known, stored)
  }, { isEqual: (a, b) => json(a) === json(b) })
  const edit = async (f: (stored: T) => T) => {
    // An edit of prefs settles once the Worker has it, so this waits only until it's stored: a read waits for the
    // edit before it
    void prefs.edit(things => {
      const stored = things.entries[key]?.value ?? null
      if (versionOf(stored) > known.version) {
        own.value = { value: f(own.peek()?.value ?? shown) }
        return things
      }
      const current = readKept(known, stored)
      const next = f(current)
      return json(next) === json(current) ? things : written(things, key, write(next), Date.now())
    }).catch(error => console.warn("Your things couldn't be written", error))
    await things.read().catch(() => {})
    return value.peek()
  }
  return Object.assign(value, { edit })
}

/** Takes in what a page of before still open has written, and sends it */
const takeOlder = () =>
  void prefs.edit(things => olderWrites(things, localStorage)).catch(() => {})

/** Starts keeping your things with the Worker, for as long as the page is open */
export const startSync = () => {
  // A page of before writes `sync` with each of its writes, which every other tab hears
  addEventListener("storage", ({ key }: StorageEvent) => key === "sync" && takeOlder())
  takeOlder()
  addEventListener("online", () => void sync())
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible")
      void sync()
  })
  // An installed app is kept from storage pressure where the browser grants it, as WebKit does Home Screen apps; a
  // tab isn't asked, as Firefox would ask its user
  if (matchMedia("(display-mode: standalone)").matches)
    void navigator.storage?.persist?.().catch(() => {})
  void sync()
}
