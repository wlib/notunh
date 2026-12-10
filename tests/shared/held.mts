// How each of your things kept for you (SYNCED in src/shared/sync.mts) holds what's yours: a list of items, each
// added and removed alone, as a starred room is, or one value replaced whole, as a permit is. Every key is said to
// be one or the other, so a key added to SYNCED doesn't compile until it's said here, and what's tested of lists
// (sync.test.mts, tests/worker/social.test.mts, tests/browser/grids/sync.browser.mts) is tested of it that day

import { type Key, SYNCED } from "../../src/shared/sync.mts"
import { readSaved } from "../../src/courses/saved.mts"
import { readSaves, setSeriesFollowed } from "../../src/social/saves.mts"

/** What a list holds, as its page reads and edits it: its items, each by a name, the value with one added or taken away, and an item's name made of a word */
export type List = {
  items:   (value: unknown) => string[],
  added:   (value: unknown, item: string) => unknown,
  removed: (value: unknown, item: string) => unknown,
  named:   (word: string) => string
}

/** A list of names, as starred rooms and dining's filters are kept, each once */
const names: List = {
  items:   value => Array.isArray(value) ? value.map(String) : [],
  added:   (value, item) => [...new Set([...names.items(value), item])],
  removed: (value, item) => names.items(value).filter(other => other !== item),
  named:   word => word
}

const goals = (value: unknown) =>
  (Array.isArray(value) ? value : []) as { name: string }[]

export const HELD: Record<Key, List | "one"> = {
  "courses-saved":     {
    ...names,
    items: readSaved,
    added: (value, item) => [...readSaved(value), item],
    // A section's key, of a CRN made of the word's letters
    named: word => `202610:${[...word.padEnd(5, "a").slice(0, 5)].map(letter => (letter.charCodeAt(0) - 97) % 10).join("")}`
  },
  "map-goals":         {
    items:   value => goals(value).map(goal => goal.name),
    added:   (value, item) => [{ lat: 43.13, lon: -70.93, name: item, by: "09:00" }, ...goals(value)],
    removed: (value, item) => goals(value).filter(goal => goal.name !== item),
    named:   word => word
  },
  "parking-permit":    "one",
  "laundry-favorites": names,
  "dining-hall":       "one",
  "dining-diets":      names,
  "dining-avoid":      names,
  "calendar-feed":     "one",
  "events-saved":      {
    items:   value => readSaves(value).follows,
    added:   (value, item) => setSeriesFollowed(readSaves(value), item, true),
    removed: (value, item) => setSeriesFollowed(readSaves(value), item, false),
    named:   word => `presence:${word}`
  },
  "class-standing":    "one"
}

/** The keys that are lists, each with how it's read and edited */
export const lists = SYNCED.flatMap(key => HELD[key] === "one" ? [] : [{ key, list: HELD[key] as List }])
