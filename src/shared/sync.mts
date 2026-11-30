// Your things kept for you as a person, beside each device's own copy: saved sections, saved trips, your permit, your
// laundry rooms, your dining hall and filters, the token your calendar feed is asked for by, the sessions you've saved
// and activities you follow, and your class standing. Each is one key, whose last write wins, by when it was made and
// then by which device made it (bruh/merge), so every device and the Worker settle on the same value whatever order
// they hear of writes in, and nobody has to decide. The Worker is the one party trusted about time, and clamps every
// stamp to its clock. A value says its format's version as all data does (format.mts), and travels and is stored as
// it is, so a device on older code holds what newer code wrote without reading it. Ahead of bruh/merge's order goes
// one rule of ours, which bruh/merge can't know of, as the version is the value's: a write of an older version never
// wins over a newer one's, however late it was made, and one of a newer version wins whatever its stamp. The Worker
// keeps by it (`absorbedByVersion`), and a device takes the Worker's answers by it (`takenByVersion`). What's here is
// what the two sides share: which keys there are, what may be sent, and that rule. The pages keep and send
// (src/shell/sync.mts), the Worker keeps a row a key (worker/social.mts)

import * as v from "valibot"
import { type Device, type Entries, type Entry, absorbed, taken } from "bruh/merge"
import { versionOf } from "./format.mts"

export type { Entries }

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

/** The most a key's value may be, as JSON */
export const MAX_BYTES = 8192

/** An entry as sent: a stamp, and any JSON value no longer than MAX_BYTES */
export const Sent = v.object({
  at:    v.pipe(v.number(), v.integer(), v.minValue(0)),
  by:    v.pipe(v.string(), v.regex(/^[\w-]{1,64}$/)),
  value: v.pipe(v.unknown(), v.check(value => value !== undefined && JSON.stringify(value).length <= MAX_BYTES, `A value is at most ${MAX_BYTES} bytes`))
})

/** Entries as sent: only keys kept for you, so never more of them than SYNCED, wherever they end up kept */
export const SentEntries = v.pipe(
  v.record(v.string(), Sent),
  v.check(entries => Object.keys(entries).every(isSynced), "Only keys kept for you")
)

/** Whether a value says a newer version than another (format.mts), as a write of it wins whatever the two's stamps */
const isNewerVersion = (a: Entry | undefined, b: Entry | undefined) =>
  versionOf(a?.value ?? null) > versionOf(b?.value ?? null)

/**
 * What's kept with what was sent taken in, as bruh/merge's `absorbed` takes it at `now`, asked at the device's clock's
 * `asked`, but by the version each value says first: a write of an older version than what's kept is never taken,
 * and one of a newer version is taken whatever its stamp, keeping it. So the Worker keeps of each key the newest
 * write by version, then by stamp, whatever order they come in. The Worker takes writes in by this, and so does a
 * browser taking in an open page of before's (src/shell/sync.mts)
 */
export const absorbedByVersion = (kept: Entries, sent: Entries, now: number, asked?: number): Entries => {
  const keyed = (keys: string[]) => Object.fromEntries(keys.map(key => [key, sent[key]]))
  const keys = Object.keys(sent)
  const [newer, older] = [keys.filter(key => isNewerVersion(sent[key], kept[key])), keys.filter(key => isNewerVersion(kept[key], sent[key]))]
  const same = absorbed(kept, keyed(keys.filter(key => !newer.includes(key) && !older.includes(key))), now, asked)
  // Taken as though nothing were kept of it, its writer's own stamp and all
  return newer.length ? { ...same, ...absorbed({}, keyed(newer), now, asked) } : same
}

/**
 * The Worker's answer taken in, as bruh/merge's `taken` takes it, but by the version each value says first, as the
 * Worker keeps them (absorbedByVersion): a key not still to send takes the Worker's entry where it's of a newer
 * version than the one here, whatever its stamp, and never one of an older version, as an answer that comes late may
 * hold
 */
export const takenByVersion = (device: Device, sent: Entries, answer: Entries): Device => {
  const next = taken(device, sent, answer)
  const entries = { ...next.entries }
  for (const key of Object.keys(answer).filter(key => !next.unsent.includes(key))) {
    if (isNewerVersion(answer[key], entries[key]))
      entries[key] = answer[key]
    else if (Object.hasOwn(device.entries, key) && isNewerVersion(device.entries[key], entries[key]))
      entries[key] = device.entries[key]
  }
  return { ...next, entries }
}
