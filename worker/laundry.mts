// The collector: every laundry machine's status changes, polled every 5 minutes while Durham's awake and every 15
// overnight, for the nightly build to learn when each room is usually busy. Each round is spread over its 5 minutes,
// a quarter of the rooms a minute, since a run gets only 10 ms of CPU. Only status changes are recorded, plus one
// current snapshot per room per poll. These polls send no User-Agent or other header of ours.
//
// And the page's rooms: each one live from the vendor, cached 30 seconds per edge, with the collector's records
// filling in when the vendor can't answer; and every room's counts at once, from those records alone

import { drizzle } from "drizzle-orm/d1"
import { eq } from "drizzle-orm"
import { ROOMS } from "../src/laundry/rooms.mts"
import { fetchMachines, type Room } from "../src/laundry/upstream.mts"
import { pollMinutes } from "../src/laundry/model.mts"
import { assess, summarize, type History, type Machine, type RoomLive, type Status, type Summaries, type Transition } from "../src/laundry/infer.mts"
import { latest, transitions, roomSnapshots } from "./schema.mts"
import { inserts } from "./rows.mts"
import type { Job } from "./collect.mts"
import type { Env } from "./env.mts"

/** The trigger in wrangler.jsonc: every minute but every fifth, which has the buses and predictions to itself */
const CRON = "1-4,6-9,11-14,16-19,21-24,26-29,31-34,36-39,41-44,46-49,51-54,56-59 * * * *"
// A round is the 5 minutes from each fifth minute. Its 4 later minutes each poll the rooms whose index mod 4 is theirs
const ROUND  = 5
const SHARDS = ROUND - 1

// A Worker holds 6 connections open at once, so rooms are fetched that many at a time, each timed from its own start
const AT_ONCE = 6
// A room taking longer has stalled, and shouldn't hold up the rest
const ROOM_TIMEOUT_MS = 8000

// D1 allows 100 bound parameters a statement and, on the free plan, 50 queries a run. So changes past this (12 inserts
// into transitions and 21 into latest) wait for the next round, which sees them as new again. A quarter of the rooms
// stays well under it, even on a first sighting of every machine
const MAX_CHANGES = 168

// Seconds a room's answer is shared between everyone looking, and every room's counts
const LIVE_SECONDS = 30
const SUMMARY_SECONDS = 300

/**
 * The transitions to record: every machine whose status differs from what we last stored, or that we've never seen.
 * A change happened since the last poll. A report stamp from since then says when. An older one, from before the
 * vendor's own cache caught up, says nothing, so the change is put halfway between the polls
 */
export const diff = (stored: ReadonlyMap<string, Status>, seen: readonly Machine[], at: number, previousAt = at): Transition[] =>
  seen
    .filter(m => stored.get(m.id) !== m.status)
    .map(m => ({
      machine:   m.id,
      room:      m.room,
      at:        !stored.has(m.id) ? at : m.at > previousAt ? Math.min(m.at, at) : Math.round((previousAt + at) / 2),
      status:    m.status,
      raw:       m.raw,
      remaining: m.remaining,
      cycle:     m.cycle
    }))

/** The rooms a minute polls, and the minute its round started */
const shard = (at: number) => {
  const step = at / 60_000 % ROUND
  return { rooms: ROOMS.filter((_, i) => i % SHARDS === step - 1), round: at - step * 60_000 }
}

/**
 * Records what a minute saw of its rooms. A round has one polls row, keyed by its start, listing as failed the rooms
 * none of its minutes fetched. So a minute that never ran leaves its rooms failed, as a whole round that never ran does
 */
const record = async (env: Env, at: number, round: number, rooms: readonly Room[], seen: readonly Machine[], fetched: ReadonlySet<string>) => {
  const db = env.DB
  const ids = rooms.map(({ id }) => id)
  const unfetched = ROOMS.filter(({ id }) => !fetched.has(id)).map(({ id }) => id)
  const [stored, polled] = await db.batch([
    db.prepare(`select machine, status from latest where room in (${ids.map(() => "?").join(", ")})`).bind(...ids),
    db.prepare("select max(at) as at from polls where at < ?").bind(round)
  ])
  const statuses = stored.results as { machine: string, status: Status }[]
  const [last]   = polled.results as { at: number | null }[]
  // These rooms were last polled as far into the round before
  const previousAt = last?.at == null ? at : last.at + at - round
  const changes = diff(new Map(statuses.map(({ machine, status }) => [machine, status])), seen, at, previousAt)
    .slice(0, MAX_CHANGES)
  const changedAt = new Map(changes.map(change => [change.machine, change.at]))
  const rows = seen
    .filter(m => changedAt.has(m.id))
    .map(m => ({
      machine: m.id, room: m.room, kind: m.kind, number: m.number, model: m.model, stack: m.stack, status: m.status,
      raw: m.raw, at: changedAt.get(m.id)!, reported: m.at, remaining: m.remaining, cycle: m.cycle
    }))
  const snapshots = [...Map.groupBy(seen, m => m.room)].map(([room, machines]) => ({ room, at, machines }))
  await db.batch([
    // Failing only what this minute and every one before it in the round failed
    db.prepare(`insert into polls (at, failed) values (?, ?) on conflict (at) do update set failed = (
      select json_group_array(value) from json_each(polls.failed) where value in (select value from json_each(excluded.failed)) order by key
    )`).bind(round, JSON.stringify(unfetched)),
    ...inserts(db, roomSnapshots, snapshots, [roomSnapshots.room]),
    ...inserts(db, transitions, changes),
    ...inserts(db, latest, rows, [latest.machine])
  ])
}

/** Each room's machines, a few rooms at a time, with nothing usable from a room counting as failing to fetch it */
const fetchAll = async (rooms: readonly Room[], signal: AbortSignal) => {
  const results: PromiseSettledResult<Machine[]>[] = []
  for (let i = 0; i < rooms.length && !signal.aborted; i += AT_ONCE)
    results.push(...await Promise.allSettled(rooms.slice(i, i + AT_ONCE).map(async ({ id }) => {
      const machines = await fetchMachines(id, AbortSignal.any([signal, AbortSignal.timeout(ROOM_TIMEOUT_MS)]))
      if (!machines.length)
        throw new Error(`No machines in ${id}`)
      return machines
    })))
  return results
}

export const collector: Job = {
  cron: CRON,
  run: async (env, at, signal) => {
    const { rooms, round } = shard(at)
    // Overnight only every third round polls
    if (!rooms.length || round / 60_000 % pollMinutes(round))
      return
    const results = await fetchAll(rooms, signal)
    const fetched = new Set(rooms.filter((_, i) => results[i]?.status === "fulfilled").map(({ id }) => id))
    const failed = rooms.filter(({ id }) => !fetched.has(id)).map(({ id }) => id)
    if (failed.length)
      console.warn(`Laundry rooms failed: ${failed.join(", ")}`)
    const seen = results.flatMap(result => result.status === "fulfilled" ? result.value : [])
    await record(env, at, round, rooms, seen, fetched)
  }
}

/**
 * Answers from the edge's cache while fresh, else makes the answer and caches it there that long. Keyed by path alone,
 * so a made-up query can't skip the cache and reach the vendor. A browser keeps neither, a hit as much as a miss: the
 * zone's Browser Cache TTL raises any `max-age` below its own (4 h) on the way out, which froze the pages' polls, so
 * the browser is told `no-store`, and the pages ask with `cache: "no-store"` besides, which no header can undo
 */
const cached = async (request: Request, seconds: number, make: () => Promise<Response>) => {
  const { origin, pathname } = new URL(request.url)
  const key = new Request(origin + pathname)
  const hit = await caches.default.match(key)
  const response = hit ?? await make()
  if (!response.ok)
    return response
  if (!hit) {
    const kept = response.clone()
    kept.headers.set("cache-control", `public, s-maxage=${seconds}`)
    await caches.default.put(key, kept)
  }
  const answer = new Response(response.body, response)
  answer.headers.set("cache-control", "no-store")
  return answer
}

type Row = typeof latest.$inferSelect

const fromLatest = (row: Row): Machine => ({
  id:        row.machine,
  room:      row.room,
  number:    row.number,
  kind:      row.kind,
  model:     row.model,
  stack:     row.stack ?? undefined,
  status:    row.status,
  raw:       row.raw,
  at:        row.reported,
  remaining: row.remaining,
  cycle:     row.cycle ?? undefined
})

/** What the collector last recorded of a room: when its machines last reported, the machines, and their histories */
const recorded = (rows: readonly Row[]) => {
  const roomChangedAt = Math.max(0, ...rows.map(row => row.at))
  return {
    at:       Math.max(...rows.map(row => row.reported)),
    machines: rows.map(fromLatest),
    history:  Object.fromEntries(rows.map(row => [row.machine, { changedAt: row.at, roomChangedAt }])) as Record<string, History>
  }
}

/** The vendor's word on a room, asked with the asker's own User-Agent since it's their request, or our last record of it */
const live = async (request: Request, env: Env, room: string) => {
  const userAgent = request.headers.get("user-agent")
  const db = drizzle(env.DB)
  const [fetched, stored, snapshots] = await Promise.allSettled([
    fetchMachines(room, AbortSignal.timeout(ROOM_TIMEOUT_MS), userAgent ? { "user-agent": userAgent } : {}),
    db.select().from(latest).where(eq(latest.room, room)),
    db.select().from(roomSnapshots).where(eq(roomSnapshots.room, room))
  ])
  const rows = stored.status === "fulfilled" ? stored.value : []
  const { history, ...record } = recorded(rows)
  const snapshot = snapshots.status === "fulfilled" ? snapshots.value[0] : undefined
  const last = snapshot ? { at: snapshot.at, machines: snapshot.machines } : record
  // A room that answers with no machines has changed shape upstream, which is no better than not answering
  if (fetched.status === "fulfilled" && fetched.value.length)
    return Response.json({ at: Date.now(), isStale: false, machines: fetched.value, history } satisfies RoomLive)
  console.warn(fetched.status === "rejected" ? fetched.reason : `No machines in ${room}`)
  return last.machines.length
    ? Response.json({ ...last, isStale: true, history } satisfies RoomLive)
    : new Response("Room unavailable", { status: 502 })
}

/** Each room's counts as of the collector's last record of it, for the list of rooms */
const summaries = async (env: Env) => {
  const now = Date.now()
  const db = drizzle(env.DB)
  const [rows, snapshots] = await db.batch([db.select().from(latest), db.select().from(roomSnapshots)])
  const rooms = Map.groupBy(rows, row => row.room)
  const current = new Map(snapshots.map(snapshot => [snapshot.room, snapshot]))
  for (const snapshot of snapshots)
    if (!rooms.has(snapshot.room))
      rooms.set(snapshot.room, [])
  return Response.json({
    at: now,
    rooms: Object.fromEntries([...rooms].map(([room, rows]) => {
      const { history, ...record } = recorded(rows)
      const { at, machines } = current.get(room) ?? record
      return [room, { at, ...summarize(machines, machines.map(m => assess(m, now, history[m.id]))) }]
    }))
  } satisfies Summaries)
}

export const room = (request: Request, env: Env, id: string) =>
  cached(request, LIVE_SECONDS, () => live(request, env, id))

export const rooms = (request: Request, env: Env) =>
  cached(request, SUMMARY_SECONDS, () => summaries(env))
