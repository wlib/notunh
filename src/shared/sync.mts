// Your things kept for you as a person, beside each device's own copy: saved sections, saved trips, your permit, your
// laundry rooms, your dining hall and filters, the token your calendar feed is asked for by, the sessions you've saved
// and activities you follow, and your class standing. A setting is one value, whose last write wins, by when it was
// made and then by which device made it (bruh/merge), so every device and the Worker settle on the same value whatever
// order they hear of writes in, and nobody has to decide. A list is items, each added and removed alone (LISTS): its
// entry marks each item with the write that last added or took it away, so two devices' writes made apart, offline,
// from a copy left open, or before they were linked, keep what each added and lose what each took away, and the value
// is made of the items still there, in the order they were added. The Worker is the one party trusted about time, and
// clamps every entry's stamp to its clock; an item's mark is its writer's, made later than every mark its writer had
// heard of, so a device's clock only decides between writes made apart of one item. The Worker takes a device's stamps
// back by as far as its clock ran ahead as it asked, which is measured a little differently each time, so a mark also
// keeps its writer's own stamp (`wrote`) and the latest stamp of each other writer's it won over (`seen`): a write
// sent again, as when its answer was lost, is told by those, never by the time it was corrected to, and can't bring
// back what another device took away since. A value says its format's version
// as all data does (format.mts), and travels and is stored as it is, so a device on older code holds what newer code
// wrote without reading it. Ahead of bruh/merge's order goes one rule of ours, which bruh/merge can't know of, as the
// version is the value's: a write of an older version never wins over a newer one's, however late it was made, and one
// of a newer version wins whatever its stamp. Only a value of version 0 that is the list its key holds is merged item
// by item; anything else, a list's value of a newer version included, is one value. The Worker keeps by these
// (`absorbedByVersion`), joins two people's things by them as a device is linked (`joinedByVersion`), and a device
// takes the Worker's answers by them (`takenByVersion`) and writes by them (`written`). An entry written by code of
// before, which marks no items, is a write of the whole list as of its stamp: what it lacks of what it was written
// over is taken away then, so a page of before still adds and removes as it did. What's here is what the two sides
// share: which keys there are, what may be sent, and those rules. The pages keep and send (src/shell/sync.mts), a list
// too long for one request in parts (`batchesOf`), and the Worker keeps a row a key (worker/social.mts)

import * as v from "valibot"
import { type Device, type Entry as Whole, absorbed, merged, taken, written as writtenWhole } from "bruh/merge"
import { versionOf } from "./format.mts"

type Stamp = Pick<Whole, "at" | "by">

/**
 * An item of a list as last written: when, by which device, and whether it was taken away then. As the Worker keeps
 * it, also its writer's own stamp for that write (`wrote`), and the latest stamp of each other writer's it won over
 * (`seen`)
 */
export type Mark = Stamp & { gone?: true, wrote?: number, seen?: Record<string, number> }

/** A key's entry, as bruh/merge's, and of a list, each of its items' marks, by the item's id */
export type Entry = Whole & { items?: Record<string, Mark> }

export type Entries = { [key: string]: Entry }

/** The keys kept for you, each named as the page that has it named it in localStorage, and nothing else is taken */
export const SYNCED = [
  "courses-saved",
  "map-goals",
  "parking-permit",
  "laundry-favorites",
  "dining-hall",
  "dining-diets",
  "dining-avoid",
  "calendar-feed",
  "events-saved",
  "class-standing"
] as const

/**
 * Where the token of your calendar feed is kept: what a calendar app asks the Worker for your saved classes and
 * events by (worker/calendar.mts), made here the first time you subscribe, and made anew to end the old address
 */
export const FEED = "calendar-feed" satisfies typeof SYNCED[number]

/** A feed's token as it's made and asked by: 128 random bits in base64url */
export const FeedToken = v.pipe(v.string(), v.regex(/^[\w-]{22}$/))

export type Key = typeof SYNCED[number]

export const isSynced = (key: string): key is Key =>
  (SYNCED as readonly string[]).includes(key)

/** The most of a key's value that may be sent in one request, as JSON */
export const MAX_BYTES = 8192

/** The most a list's marks may be, as JSON, which its items still there and the latest of those taken away fit in */
const MAX_MARKS_BYTES = 8 * MAX_BYTES

const Device = v.pipe(v.string(), v.regex(/^[\w-]{1,64}$/))

/** An entry as sent: a stamp, any JSON value no longer than MAX_BYTES, and of a list, its items' marks */
export const Sent = v.object({
  at:    v.pipe(v.number(), v.integer(), v.minValue(0)),
  by:    Device,
  value: v.pipe(v.unknown(), v.check(value => value !== undefined && JSON.stringify(value).length <= MAX_BYTES, `A value is at most ${MAX_BYTES} bytes`)),
  items: v.optional(v.pipe(
    v.record(v.string(), v.object({
      at: v.pipe(v.number(), v.safeInteger()),
      by: Device,
      gone: v.optional(v.literal(true)),
      wrote: v.optional(v.pipe(v.number(), v.safeInteger()))
    })),
    v.check(items => JSON.stringify(items).length <= MAX_MARKS_BYTES, `A list's marks are at most ${MAX_MARKS_BYTES} bytes`)
  ))
})

/** Entries as sent: only keys kept for you, so never more of them than SYNCED, wherever they end up kept */
export const SentEntries = v.pipe(
  v.record(v.string(), Sent),
  v.check(entries => Object.keys(entries).every(isSynced), "Only keys kept for you")
)

//#region Lists

/** An item of a list, as its id, and the item itself */
type Item = [id: string, item: unknown]

/**
 * How a key's value is a list of items: its items, the oldest added first, or none where the value isn't the list the
 * key holds, and the value made of items, the oldest first. An item is told by its id, so one changed is the same
 * item written again
 */
type Shape = {
  items: (value: unknown) => Item[] | undefined,
  value: (items: readonly Item[]) => unknown
}

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === "string")

/** Names, each once, in the order they were added: rooms starred, dining's filters, and sections saved */
const names: Shape = {
  items: value => isNames(value) ? value.map(name => [name, name]) : undefined,
  value: items => items.map(([name]) => name)
}

/** Trips saved, the newest first, each a place to be at by a time of day, told by both */
const trips: Shape = {
  items: value => Array.isArray(value) && value.every(trip => typeof trip?.name === "string" && typeof trip.by === "string")
    ? value.map((trip: { name: string, by: string }): Item => [`${trip.by} ${trip.name}`, trip]).reverse()
    : undefined,
  value: items => items.map(([, trip]) => trip).reverse()
}

const SESSION = "session "
const FOLLOW = "follow "

/** Events saved (src/social/saves.mts): each session by its id, with when it ends, and each activity followed by its key */
const saves: Shape = {
  items: value => {
    const { sessions, follows, ...rest } = Object(value) as Record<string, unknown>
    const isSessions = typeof sessions === "object" && sessions !== null && !Array.isArray(sessions) && Object.values(sessions).every(end => typeof end === "number")
    return isSessions && isNames(follows) && Object.keys(rest).length === 0
      ? [...Object.entries(sessions).map(([id, end]): Item => [SESSION + id, end]), ...follows.map((key): Item => [FOLLOW + key, key])]
      : undefined
  },
  value: items => ({
    sessions: Object.fromEntries(items.flatMap(([id, end]) => id.startsWith(SESSION) ? [[id.slice(SESSION.length), end]] : [])),
    follows:  items.flatMap(([id, key]) => id.startsWith(FOLLOW) ? [key] : [])
  })
}

/** The keys that are lists, each with its shape; every other key is one value */
export const LISTS: Partial<Record<Key, Shape>> = {
  "courses-saved":     names,
  "map-goals":         trips,
  "laundry-favorites": names,
  "dining-diets":      names,
  "dining-avoid":      names,
  "events-saved":      saves
}

/**
 * A value's items by id, and the shape they're read by, where its key is a list and it's that list, as code of this
 * version writes it
 */
const itemsOf = (key: string, value: unknown) => {
  const shape = isSynced(key) && versionOf(value) === 0 ? LISTS[key] : undefined
  const pairs = shape?.items(value)
  if (shape && pairs)
    return { shape, items: new Map(pairs) }
}

/** How long an item taken away stays marked so, behind a list's latest mark, and how many such marks a list keeps at most */
const GONE_FOR = 180 * 86_400_000
const MAX_GONE = 256

/** A list as marks and items: each item's latest mark, taken away or not, and each item still there */
type List = { shape: Shape, marks: Map<string, Mark>, items: Map<string, unknown> }

/** A mark's stamp by its writer's own clock, which a write sent again still says, whatever time it's corrected to */
const stampOf = ({ at, wrote }: Mark) => wrote ?? at

/** The latest stamp of a writer's that a mark has won over, by that writer's own clock, or none */
const heardOf = (mark: Mark, by: string) =>
  mark.seen && Object.hasOwn(mark.seen, by) ? mark.seen[by] : -Infinity

/**
 * Whether a mark takes another's place. Of one writer's, the later by the writer's own stamps, then one taken away,
 * then the Worker's copy, which says `wrote`. Of two writers', never one the other has already won over, and else the
 * later by corrected time, as bruh/merge orders stamps
 */
const supersedes = (next: Mark, prior: Mark) => {
  if (next.by !== prior.by) {
    if (stampOf(next) <= heardOf(prior, next.by))
      return false
    if (stampOf(prior) <= heardOf(next, prior.by))
      return true
    return isNewerStamp(next, prior)
  }
  if (stampOf(next) !== stampOf(prior))
    return stampOf(next) > stampOf(prior)
  if (next.gone !== prior.gone)
    return !!next.gone
  return next.wrote !== undefined && prior.wrote === undefined
}

/**
 * A mark that won, remembering the one it won over: the latest stamp of each other writer's, in the writers' order,
 * so it's kept the same however they were heard
 */
const remember = (winner: Mark, other: Mark): Mark => {
  if (winner.by === other.by && !other.seen)
    return winner
  const seen = new Map(Object.entries(winner.seen ?? {}))
  for (const [by, at] of [...Object.entries(other.seen ?? {}), [other.by, stampOf(other)] as const])
    if (by !== winner.by)
      seen.set(by, Math.max(at, seen.get(by) ?? -Infinity))
  return { ...winner, seen: Object.fromEntries([...seen].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) }
}

/**
 * A key's entry as a list, or none where the key or its value isn't one. Its items are marked as it marks them, where
 * that agrees with its value; one its value has that it doesn't mark as there is marked as added by the entry's write,
 * a moment before for each older one, so they keep their order, as an entry of code of before has every item, each with its writer's own stamp where the entry says one; one it
 * marks as there that its value lacks is marked as taken away by it. An entry that marks nothing, written whole by
 * code of before, written `over` another, takes away everything of that one's it lacks
 */
const listOf = (key: string, entry: Entry | undefined, over?: List): List | undefined => {
  if (!entry)
    return
  const found = itemsOf(key, entry.value)
  if (!found)
    return undefined
  const { shape, items } = found
  const marks = new Map(Object.entries(entry.items ?? {}))
  const { at, by, wrote } = entry
  /** A mark of the entry's own write, `back` moments before it, with its writer's own stamp where the entry says it */
  const own = (back: number): Mark => ({ at: at - back, by, ...wrote !== undefined && { wrote: wrote - back } })
  ;[...items.keys()].forEach((id, i, ids) => {
    const mark = marks.get(id)
    if (!mark || mark.gone)
      marks.set(id, own(ids.length - 1 - i))
  })
  const unmarked = !entry.items && over ? [...over.items.keys()] : []
  for (const id of [...marks.keys(), ...unmarked])
    if (!items.has(id) && !marks.get(id)?.gone)
      marks.set(id, { ...own(0), gone: true })
  return { shape, marks, items }
}

/** Two lists as one: each item as its latest mark has it, so the same whichever is first, and the same again */

const joined = (a: List, b: List): List => {
  const marks = new Map(a.marks)
  const items = new Map(a.items)
  for (const [id, mark] of b.marks) {
    const before = marks.get(id)
    if (before && !supersedes(mark, before)) {
      marks.set(id, remember(before, mark))
      continue
    }
    marks.set(id, before ? remember(mark, before) : mark)
    if (mark.gone)
      items.delete(id)
    else
      items.set(id, b.items.get(id))
  }
  return { shape: a.shape, marks, items }
}

/** Marks the oldest first, by stamp and then by id */
const byMark = (a: [string, Mark], b: [string, Mark]) =>
  a[1].at - b[1].at || (a[1].by < b[1].by ? -1 : a[1].by > b[1].by ? 1 : 0) ||
    stampOf(a[1]) - stampOf(b[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)

/** The items still there, as marked, the oldest added first */
const there = (marks: Map<string, Mark>) =>
  [...marks].filter(([, mark]) => !mark.gone).sort(byMark)

/**
 * A list's entry, as stamped: its value of the items still there, the oldest added first, and its marks, but those
 * taken away long before its latest, or beyond the latest MAX_GONE, which nothing still to come would be older than
 */
const entryOf = ({ shape, marks, items }: List, { at, by, wrote }: Entry): Entry => {
  const latest = Math.max(...[...marks.values()].map(mark => mark.at))
  const kept = there(marks).filter(([id]) => items.has(id))
  const gone = [...marks].filter(([, mark]) => mark.gone && mark.at >= latest - GONE_FOR).sort(byMark).slice(-MAX_GONE)
  return {
    value: shape.value(kept.map(([id]) => [id, items.get(id)])),
    at,
    by,
    ...wrote !== undefined && { wrote },
    items: Object.fromEntries([...kept, ...gone].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  }
}

/**
 * Entries as the requests that send them, each within what one may hold (Sent): everything in the first, and a list
 * too long for it over more, its marks halved until each part fits. A mark says of its own item alone, so a part takes
 * away nothing of the items it leaves out, and parts taken again, as when an answer was lost, change nothing
 */
export const batchesOf = (entries: Entries): Entries[] => {
  const first: Entries = {}
  const batches = [first]
  for (const [key, entry] of Object.entries(entries)) {
    const list = entry.items && listOf(key, entry)
    if (!list) {
      first[key] = entry
      continue
    }
    const marked = [...there(list.marks), ...[...list.marks].filter(([, mark]) => mark.gone)]
    const split = (marks: [string, Mark][]): Entry[] => {
      const part = {
        ...entry,
        value: list.shape.value(marks.flatMap(([id, mark]): Item[] => mark.gone ? [] : [[id, list.items.get(id)]])),
        items: Object.fromEntries(marks.map(([id, { seen: _seen, ...mark }]) => [id, mark]))
      }
      if (marks.length <= 1 || v.is(Sent, part))
        return [part]
      const half = Math.ceil(marks.length / 2)
      return [...split(marks.slice(0, half)), ...split(marks.slice(half))]
    }
    const [firstPart, ...rest] = split(marked)
    first[key] = firstPart
    rest.forEach((part, i) => (batches[i + 1] ??= {})[key] = part)
  }
  return batches
}

/** Whether two entries of a list hold the same items and marks */
const isSameList = (a: Entry, b: Entry) =>
  JSON.stringify(a.value) === JSON.stringify(b.value) && JSON.stringify(a.items) === JSON.stringify(b.items)

/** Whether two entries are one write, as kept: so an entry joined with what it already had is left as it was */
const isSame = (a: Entry, b: Entry) =>
  a.at === b.at && a.by === b.by && a.wrote === b.wrote && isSameList(a, b)

/** A list's entry joined with another's, under the stamp given, or as it was where that changes nothing */
const joinedEntry = (a: List, b: List, stamp: Entry, was: Entry) => {
  const entry = entryOf(joined(a, b), stamp)
  return isSame(entry, was) ? was : entry
}

/**
 * A write by the device at its clock's `now`, as bruh/merge's `written` makes it, and of a list, each item added,
 * changed, moved, or taken away marked as this write, later than every mark the device has heard of and every stamp of
 * its own a mark remembers, so it's never
 * lost to one it was made after; an item it left where it was keeps its mark, so another device's write of it made
 * meanwhile isn't undone by this one
 */
export const written = (device: Device, key: string, value: unknown, now: number): Device => {
  const next = writtenWhole(device, key, value, now)
  const found = itemsOf(key, value)
  if (!found)
    return next
  const { shape, items } = found
  const before = listOf(key, device.entries[key]) ?? { marks: new Map(), items: new Map() }
  let at = next.entries[key].at
  for (const mark of before.marks.values()) {
    const own = mark.by === device.by ? stampOf(mark) : heardOf(mark, device.by)
    at = Math.max(at, mark.at + 1, own + 1)
  }
  const isKept = (id: string) =>
    before.items.has(id) && JSON.stringify(before.items.get(id)) === JSON.stringify(items.get(id))
  /** The list with these items marked as this write's, a moment apart in the order given, and those it lacks taken away */
  const marked = (ids: string[]) => {
    const marks = new Map(before.marks)
    ids.forEach((id, i) => marks.set(id, { at: at + i, by: device.by }))
    for (const id of before.items.keys())
      if (!items.has(id))
        marks.set(id, { at, by: device.by, gone: true })
    return marks
  }
  // Each item added or changed is marked as this write's; where that leaves the items in another order than they're
  // written in, as one moved does, every item from the first out of place on is marked too, so the order holds
  const idsOf = (pairs: Item[]) =>
    shape.items(shape.value(pairs))!.map(([id]) => id)
  const ids = idsOf([...items])
  const changed = ids.filter(id => !isKept(id))
  const order = idsOf(there(marked(changed)).map(([id]): Item => [id, items.get(id)]))
  const moved = ids.findIndex((id, i) => order[i] !== id)
  const marks = marked(moved < 0 ? changed : ids.filter((id, i) => i >= moved || !isKept(id)))
  return { ...next, entries: { ...next.entries, [key]: entryOf({ shape, marks, items }, { ...next.entries[key], at }) } }
}

//#endregion

/** Whether a value says a newer version than another (format.mts), as a write of it wins whatever the two's stamps */
const isNewerVersion = (a: Entry | undefined, b: Entry | undefined) =>
  versionOf(a?.value ?? null) > versionOf(b?.value ?? null)

/**
 * What's kept and what's sent as bruh/merge may order them by stamp: each without the keys the other holds a newer
 * version of
 */
const comparable = (kept: Entries, sent: Entries) => {
  const base = { ...kept }
  const incoming = { ...sent }
  for (const key of Object.keys(sent)) {
    if (isNewerVersion(sent[key], kept[key]))
      delete base[key]
    else if (isNewerVersion(kept[key], sent[key]))
      delete incoming[key]
  }
  return [base, incoming] as const
}

/** Whether an entry's stamp is newer than another's, as bruh/merge orders them */
const isNewerStamp = (a: Stamp, b: Stamp) =>
  a.at > b.at || (a.at === b.at && a.by > b.by)

/**
 * An entry as sent, by the Worker's clock at `now`, asked at the device's clock's `asked`: its stamp and its writer's
 * marks not yet taken, which say no `wrote`, taken back by as far as the device's clock ran ahead, as bruh/merge's
 * `absorbed` takes the entry's, and none later than now. Each mark says its writer's own stamp from here on
 */
const clamped = (entry: Entry, now: number, asked: number): Entry => {
  const ahead = Math.max(0, asked - now)
  const at = Math.min(entry.at - ahead, now)
  // A list written whole, by a page of before, is marked by its entry's stamps (listOf), so it says its writer's own
  if (!entry.items)
    return { ...entry, at, wrote: entry.at }
  return {
    ...entry, at,
    items: Object.fromEntries(Object.entries(entry.items).map(([id, mark]) => {
      const pending = mark.wrote === undefined && mark.by === entry.by
      return [id, { ...mark, at: Math.min(mark.at - (pending ? ahead : 0), now), wrote: stampOf(mark) }]
    }))
  }
}

/**
 * What's kept with what was sent taken in, as bruh/merge's `absorbed` takes it at `now`, asked at the device's clock's
 * `asked`, but by the version each value says first: a write of an older version than what's kept is never taken,
 * and one of a newer version is taken whatever its stamp, keeping it. So the Worker keeps of each key the newest
 * write by version, then by stamp, whatever order they come in; and of a list kept and sent, both joined, under
 * whichever stamp that leaves. The Worker takes writes in by this, and so does a browser taking in an open page of
 * before's (src/shell/sync.mts). Taken in again, a write changes nothing, and a list's entry is left just as kept
 */
export const absorbedByVersion = (kept: Entries, sent: Entries, now: number, asked = now): Entries => {
  const [base, incoming] = comparable(kept, sent)
  const next: Entries = absorbed(base, incoming, now, asked)
  for (const key of Object.keys(incoming)) {
    const mine = listOf(key, kept[key])
    // A write of the whole list takes away what it lacks only as it's taken, never heard again, as an answer lost
    // sends it again; and no item is marked later than now, so no device's clock can win every write of it after
    const theirs = listOf(key, clamped(sent[key], now, asked), next[key] !== kept[key] ? mine : undefined)
    if (theirs && mine) {
      const entry = joinedEntry(mine, theirs, next[key], kept[key])
      next[key] = sent[key].items && isSameList(entry, kept[key]) ? kept[key] : entry
    } else if (theirs && next[key] !== kept[key])
      next[key] = entryOf(theirs, next[key])
  }
  return next
}

/**
 * Two people's things as one's, as linking a device makes them: of each key, the newer by version, then by stamp, as
 * bruh/merge's `merged` keeps it, and of a list both have, both joined under the newer stamp. The same whichever is
 * first, so it's the same whichever device is linked to which
 */
export const joinedByVersion = (a: Entries, b: Entries): Entries => {
  const [left, right] = comparable(a, b)
  const next: Entries = merged(left, right)
  for (const key of Object.keys(right)) {
    const [mine, theirs] = [listOf(key, left[key]), listOf(key, right[key])]
    if (mine && theirs)
      next[key] = joinedEntry(mine, theirs, next[key], a[key])
  }
  return next
}

/**
 * The Worker's answer taken in, as bruh/merge's `taken` takes it, but by the version each value says first, as the
 * Worker keeps them (absorbedByVersion): a key not still to send takes the Worker's entry where it's of a newer
 * version than the one here, whatever its stamp, and never one of an older version, as an answer that comes late may
 * hold. A list here and in the answer takes in the answer's items, whenever it comes, as joining it again changes
 * nothing; a list still to send keeps its own stamp, so it's still the write to send
 */
export const takenByVersion = (device: Device, sent: Entries, answer: Entries): Device => {
  const next = taken(device, sent, answer)
  const entries: Entries = { ...next.entries }
  for (const [key, remote] of Object.entries(answer)) {
    const pending = next.unsent.includes(key)
    if (!pending) {
      if (isNewerVersion(remote, entries[key]))
        entries[key] = remote
      else if (Object.hasOwn(device.entries, key) && isNewerVersion(device.entries[key], entries[key]))
        entries[key] = device.entries[key]
    }
    const local = entries[key]
    const mine = listOf(key, local)
    const theirs = listOf(key, remote)
    if (mine && theirs) {
      const stamp = !pending && isNewerStamp(remote, local) ? remote : local
      entries[key] = joinedEntry(mine, theirs, stamp, local)
    }
  }
  return { ...next, entries }
}
