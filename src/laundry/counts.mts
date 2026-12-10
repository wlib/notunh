// Every laundry room's counts as the Worker's collector last saw them (/api/laundry/rooms, worker/laundry.mts), which
// the laundry page and the map's Campus both ask for the same way: past the browser's cache, polled at the edge's
// pace, and soon again after an ask that failed

import * as v from "valibot"
import { backoff } from "bruh/time"
import { KINDS, type Summaries } from "./infer.mts"
import { getJson } from "../shared/json.mts"
import { LIVE, reported } from "../shell/observed.mts"

const Counts = v.looseObject({ total: v.number(), free: v.number(), done: v.number(), out: v.number() })
const RoomCounts = v.looseObject({ ...Object.fromEntries(KINDS.map(kind => [kind, Counts])), at: v.number() })

/** The counts as answered, but for a room's that don't fit, which is left out, as a room the collector hasn't seen is */
const FitSummaries = v.object({
  at:    v.number(),
  rooms: v.pipe(v.record(v.string(), v.unknown()), v.transform(rooms => Object.fromEntries(Object.entries(rooms).filter(([, room]) => v.is(RoomCounts, room)))))
}) as v.GenericSchema<unknown, Summaries>

/**
 * Every room's counts, asked past the browser's cache, which a header can't be trusted to keep out of: the zone's
 * Browser Cache TTL raised the Worker's `max-age=0` to 4 hours, and every poll was answered from the disk
 */
export const askCounts = reported((_: unknown, signal: AbortSignal) => getJson("/api/laundry/rooms", { signal, cache: "no-store", schema: FitSummaries }))

/**
 * How the counts are polled while shown: every 5 minutes, as the edge keeps them that long, and after an ask that
 * failed again in 15 s, then each minute until one's answered
 */
export const COUNTS_POLL = { every: 5 * 60_000, retry: backoff([15_000, 60_000]), ...LIVE }

/** When the counts are of: the latest any room was seen, or when they were made where none has been */
export const seenAt = ({ at, rooms }: Summaries) => {
  const seen = Object.values(rooms).map(room => room.at)
  return seen.length ? Math.max(...seen) : at
}
