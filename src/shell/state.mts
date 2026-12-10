// Reactive state helpers beyond plain values: what's remembered between visits, and small comparisons and edits for
// sets and lists, as a derived value passed on only when it changes is compared by

import { own, r, watch } from "bruh/reactive"
import { type Format, format, read, readKept, versionOf } from "../shared/format.mts"

//#region Remembered between visits

// In localStorage where the browser allows it. Storage can throw, as in private browsing or when full, and what
// comes back may have been written by older code or newer, as another tab's or a page cached from an earlier release
// is, so it's read as unknown, by a format (src/shared/format.mts): what older code kept is upgraded as it's read, and
// what newer code kept is neither read nor written over, by any key's write. What's yours of it, kept for you by the
// Worker too, is sync.mts's, kept in one document beside the reminders rather than here

/** What's kept under a key as it is, whatever its version, or null if there's nothing or it can't be read */
const kept = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null")
  }
  catch {
    return null
  }
}

/** A remembered value of no version, or null if there's none, it can't be read, or newer code kept it as a version */
export const stored = (key: string): unknown => {
  const value = kept(key)
  return versionOf(value) ? null : value
}

/**
 * Keeps a value under a key, unless what's there says a newer version than it does: only newer code wrote that, and
 * only code as new writes over it
 * @returns whether it's kept
 */
export const store = (key: string, value: unknown) => {
  try {
    if (versionOf(kept(key)) > versionOf(value))
      return false
    localStorage.setItem(key, JSON.stringify(value))
    return true
  }
  catch {
    return false
  }
}

/** What follows each key's value on this page, to show what another tab writes */
const followers = new Map<string, Set<() => void>>()

// Another tab's write is taken as it's made, so the next write here is of what's kept, not of what this tab read
// when it loaded. Clearing storage says so for every key at once
if (typeof addEventListener === "function")
  addEventListener("storage", ({ key, storageArea }: StorageEvent) => {
    if (storageArea !== localStorage)
      return
    for (const [followed, follows] of followers)
      if (key === null || key === followed)
        for (const follow of follows)
          follow()
  })

/**
 * A value remembered between visits under a key, read by a format that reads anything, or by a function that does,
 * which is a format of version 0. Values to store go through write when they aren't JSON as they are. It's kept only
 * once it's other than what's there as this code reads it, so reading is never a write of its own: what older code
 * kept stays as it was until it's changed. What newer code kept reads as nothing kept and is left as it is: the value
 * here is then this page's alone, until code that reads what's there runs. It follows what another tab writes, but
 * for what newer code wrote, and is kept and followed until the scope it's made in, if any, is disposed
 */
export const remembered = <T,>(key: string, by: Format<T> | ((stored: unknown) => T), write: (value: T) => unknown = value => value) => {
  const known = typeof by === "function" ? format(by) : by
  const value = r(readKept(known, kept(key)))
  watch([value], () => {
    const json = write(value.value)
    if (JSON.stringify(json) !== JSON.stringify(write(readKept(known, kept(key)))))
      store(key, json)
  })
  const follow = () => {
    const found = kept(key)
    if (!("newer" in read(known, found)))
      value.value = readKept(known, found)
  }
  const follows = followers.get(key) ?? new Set()
  followers.set(key, follows.add(follow))
  own(() => follows.delete(follow))
  return value
}

//#endregion

/** Whether two lists are the same, each item the very one in its place, or the same as `isSame` tells two made anew */
export const isSameList = <T,>(a: readonly T[], b: readonly T[], isSame: (a: T, b: T) => boolean = (a, b) => a === b) =>
  a.length === b.length && a.every((item, i) => isSame(item, b[i]))

/** Whether two values say the same as JSON, as what's read again from the Worker mostly does, though made anew */
export const isSameJson = <T,>(a: T, b: T) =>
  JSON.stringify(a) === JSON.stringify(b)

export const isSameSet = <T,>(a: ReadonlySet<T>, b: ReadonlySet<T>) =>
  a.size === b.size && [...a].every(item => b.has(item))

/** The set with an item added if it wasn't there, or taken out if it was */
export const toggled = <T,>(set: ReadonlySet<T>, item: T) => {
  const next = new Set(set)
  if (!next.delete(item))
    next.add(item)
  return next
}
