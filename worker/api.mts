// The few requests that reach the Worker: learning's and archiving's token-gated rows, models, timetables, and what
// learning derives, public health, the laundry page's rooms, the laundry page under each room's own address, the
// rooms' bookings (rooms.mts), buildings' photos (photos.mts), final exams for a verified device (finals.mts),
// calendar files and a person's feed (calendar.mts), the pages a shared link opens, pins' and the map's, with their
// previews (preview.mts), and the procedures pages call (`api`, through bruh/rpc): devices' reminders, each device's
// own by its secret, and the social ones (social.mts). Pages call them through `#api`, which is this module in the
// Worker and in Node, and a proxy of its procedures in the browser (src/shell/api.mts). Every other page and asset is
// served without it

import { Hono } from "hono/tiny"
import { bearerAuth } from "hono/bearer-auth"
import { timingSafeEqual } from "hono/utils/buffer"
import { sValidator } from "@hono/standard-validator"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { drizzle } from "drizzle-orm/d1"
import * as v from "valibot"
import { serve } from "bruh/rpc"
import { ROOMS } from "../src/laundry/rooms.mts"
import { Day } from "../src/shared/time.mts"
import { describeIssues } from "../src/shared/json.mts"
import type { Env } from "./env.mts"
import { ROWS, health, read, storage } from "./rows.mts"
import { MODELS, acquireFeed, feedJson, feedList, latestModel, saveModel } from "./models.mts"
import { DERIVED, commit, derivedOf, putPart } from "./derived.mts"
import { room, rooms } from "./laundry.mts"
import { type Ask, vapidOf } from "./reminders.mts"
import type { Answer } from "bruh/propose"
import { type Watches, Subscription } from "../src/reminders/watch.mts"
import { social } from "./social.mts"
import { previews } from "./preview.mts"
import { rooms as bookings } from "./rooms.mts"
import { photos } from "./photos.mts"
import { calendars } from "./calendar.mts"
import { finals } from "./finals.mts"
import { type Call, type Worker, Sent, call, limit, parsed, refused } from "./procedure.mts"
import { bearerFrom, cookieOf } from "./session.mts"
import { legacy } from "./legacy.mts"

export const app = new Hono<Worker>()

/** Only the workflows, by BUILD_TOKEN, which with none set is nobody, on each route of theirs */
const isBuild = bearerAuth<Worker>({
  verifyToken: async (token, c) => Boolean(c.env.BUILD_TOKEN) && timingSafeEqual(token, c.env.BUILD_TOKEN!)
})

/** Part of a request as a schema makes it, its JSON body by default, or a 400 saying what's wrong with it */
const valid = <S extends StandardSchemaV1, T extends "json" | "form" | "query" | "param" = "json">(schema: S, target = "json" as T) =>
  sValidator(target, schema, (result, c) => result.success ? undefined : c.text(describeIssues(result.error), 400))

const entryOf = (name: string) =>
  Object.hasOwn(ROWS, name) ? ROWS[name] : undefined

const isDerived = (name: string): name is keyof typeof DERIVED =>
  Object.hasOwn(DERIVED, name)

const SHA256 = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))
const GENERATION = v.pipe(v.string(), v.uuid())
const PART = v.pipe(v.string(), v.digits(), v.transform(Number))

app.get("/api/health", async c =>
  c.json(await health(c.env), 200, { "cache-control": "no-store" })
)

// Counting every row reads every row, so only on demand, and only the workflows'
app.get("/api/storage", isBuild, async c =>
  c.json(await storage(c.env), 200, { "cache-control": "no-store" })
)

app.get("/api/rows/:name", isBuild, async c => {
  const entry = entryOf(c.req.param("name"))
  return entry
    ? c.json(await read(c.env, entry, c.req.query("day"), Number(c.req.query("after") ?? 0)))
    : c.notFound()
})

// The latest stored, with its revision
app.get("/api/models/:name", isBuild, async c => {
  const name = c.req.param("name")
  if (!MODELS.includes(name))
    return c.notFound()
  const [model] = await latestModel(drizzle(c.env.DB), name)
  return c.json({ state: model?.state ?? null, revision: model?.revision ?? null })
})

// Stores a state through a day if the latest is still the one the writer expects, by its revision or null for none, else 409
app.post("/api/models/:name", isBuild, valid(v.object({ expect: v.nullable(v.string()), state: v.looseObject({ through: Day }) })), async c => {
  const name = c.req.param("name")
  if (!MODELS.includes(name))
    return c.notFound()
  const { expect, state } = c.req.valid("json")
  return await saveModel(drizzle(c.env.DB), name, state.through, state, expect)
    ? c.body(null, 204)
    : c.text("Stored by another build since it was read", 409)
})

// Every timetable acquired, the earliest first, and one by its id, as its JSON
app.get("/api/feeds", isBuild, async c =>
  c.json(await feedList(drizzle(c.env.DB)))
)

app.get("/api/feeds/:id", isBuild, async c => {
  const feed = await feedJson(drizzle(c.env.DB), c.req.param("id"))
  return feed === undefined ? c.notFound() : c.body(feed, 200, { "content-type": "application/json" })
})

// A timetable learning has, as a form of what the feed says of itself and its two files, acquired now unless it's
// the one last acquired
const Acquired = v.object({
  id:       SHA256,
  source:   SHA256,
  version:  v.string(),
  start:    v.union([Day, v.literal("")]),
  end:      v.union([Day, v.literal("")]),
  feed:     v.instance(File),
  original: v.instance(File)
})
app.post("/api/feeds", isBuild, valid(Acquired, "form"), async c => {
  const { feed, original, ...about } = c.req.valid("form")
  const acquired = await acquireFeed(drizzle(c.env.DB), { ...about, feed: await feed.text(), original: new Uint8Array(await original.arrayBuffer()) }, Date.now())
  return c.json({ acquired })
})

// What's derived from a day by a name, as its last committed generation, or null while there's none
app.get("/api/derived/:name", isBuild, valid(v.object({ day: Day }), "query"), async c => {
  const name = c.req.param("name")
  return isDerived(name) ? c.json(await derivedOf(c.env.DB, name, c.req.valid("query").day) ?? null) : c.notFound()
})

// A part of a generation, as its bytes, and the manifest that commits a generation once all its parts are stored,
// else 409
app.put("/api/chunks/:generation/:part", isBuild, valid(v.object({ generation: GENERATION, part: PART }), "param"), async c => {
  const { generation, part } = c.req.valid("param")
  const body = new Uint8Array(await c.req.arrayBuffer())
  if (!body.length)
    return c.text("A part has bytes", 400)
  await putPart(drizzle(c.env.DB), generation, part, body)
  return c.body(null, 204)
})

app.post("/api/derived/:name", isBuild, valid(v.object({ day: Day, identity: v.string(), generation: GENERATION, parts: v.pipe(v.number(), v.integer(), v.minValue(1)) })), async c => {
  const name = c.req.param("name")
  if (!isDerived(name))
    return c.notFound()
  const { day, ...manifest } = c.req.valid("json")
  return await commit(c.env.DB, name, day, manifest)
    ? c.body(null, 204)
    : c.text("Not every part of the generation is stored", 409)
})

app.get("/api/laundry/rooms", c =>
  rooms(c.req.raw, c.env)
)

app.get("/api/laundry/rooms/:id", c => {
  const id = c.req.param("id")
  return ROOMS.some(room => room.id === id) ? room(c.req.raw, c.env, id) : c.notFound()
})

// Reminders: the public key pages subscribe to pushes with, and each device's reminders, kept by its Durable Object
// (reminders.mts) and reached by its id, given its secret. Where they aren't set up, as in Previews, there's none
const NOT_SET_UP = "Reminders aren't set up here"

/** The asking device's Durable Object, asked something as it and with its secret, refused as the object refuses it, or 404 where reminders aren't set up */
const ask = async (c: Call, asked: (who: { device: string, secret: string }) => Ask) => {
  const credential = bearerFrom(c.req.header("authorization"))
  if (!credential)
    throw refused("No secret", 401)
  if (!c.env.REMINDERS || !vapidOf(c.env))
    throw refused(NOT_SET_UP, 404)
  const answer = await c.env.REMINDERS.get(c.env.REMINDERS.idFromName(credential.device)).fetch("https://reminders/", { method: "POST", body: JSON.stringify(asked(credential)) })
  if (!answer.ok)
    throw refused(await answer.text(), answer.status)
  return answer
}

/** The procedures pages call through `#api`, each a function of the arguments the page gave, reading its request through `call()` */
export const api = {
  ...social,

  pushKey: () => {
    const c = call()
    const vapid = vapidOf(c.env)
    if (!vapid || !c.env.REMINDERS)
      throw refused(NOT_SET_UP, 404)
    return { key: vapid.publicKey }
  },

  /**
   * The device's watches, synced (src/reminders/browser/store.mts): the commands the phone has pending, each decided
   * once by its Reminders object however often it's sent, answered with the watches as kept, the number they're
   * decided through, and why any was refused. The subscription pushes reach the phone by goes beside them, where it
   * has one, as it's the phone's to say afresh, not a command. Only so many setting watches a minute from one
   * address, since any client can mint device ids and each is an object of its own
   */
  reminders: async (sent: v.InferInput<typeof Sent>, subscription?: Subscription): Promise<Answer<Watches>> => {
    const c = call()
    const asked = parsed(Sent, sent)
    if (asked.proposals.some(({ command }) => Object(command).kind === "set"))
      await limit(c, "Too many reminders set from here; try again in a minute")
    const given = subscription === undefined ? undefined : parsed(Subscription, subscription)
    return (await ask(c, who => ({ kind: "sync", ...who, sent: asked, ...given && { subscription: given } }))).json()
  },

  /** One watch set or cancelled alone, as pages of versions before ask (legacy.mts): nothing, or refused with why */
  remindOnce: async (command: unknown, subscription?: unknown) => {
    const c = call()
    if (Object(command).kind === "set")
      await limit(c, "Too many reminders set from here; try again in a minute")
    await ask(c, who => ({ kind: "command", ...who, command, ...v.is(Subscription, subscription) && { subscription } }))
  },

  forgetDevice: async () =>
    void await ask(call(), who => ({ kind: "forget", ...who }))
}

export type Api = typeof api

// The routes pages of versions before called, each its procedure now, for as long as such pages may still be open
// (legacy.mts, docs/rollout.md), run through this Worker itself as the procedure's own request
app.route("/", legacy(async (request, c) => {
  let ctx: typeof c.executionCtx | undefined
  try {
    ctx = c.executionCtx
  }
  catch {
    // Called without one, as in Node
  }
  return app.fetch(request, c.env, ctx)
}))

// Each procedure by its name, as bruh/rpc's wire has it, its device's cookie renewed with the answer where it was
// asked as one (social.mts). POST alone, as every procedure is called; the token-gated routes above come first
const procedures = serve<{ c: Call }>(api, { base: "/api" })
app.post("/api/:procedure", async (c, next) => {
  await next()
  const { credential } = c.var
  if (credential)
    c.res.headers.append("set-cookie", cookieOf(credential, new URL(c.req.url).protocol === "https:"))
}, c => procedures(c.req.raw, { c }))

// What's booked in the rooms 25Live books, said to each asker as they may see it (rooms.mts)
app.route("/", bookings)

// Final exams, for a device with a verified UNH address (finals.mts)
app.route("/", finals)

// Buildings' photos, at a width, from the edge (photos.mts)
app.route("/", photos)

// Calendar files of events, series, sections and a person's feed, and someone's own calendar fetched for them (calendar.mts)
app.route("/", calendars)

// The pages a shared link or a search opens, pins', the map's and laundry rooms', each headed and summarized as what
// it's of, and their cards (preview.mts)
app.route("/", previews)

// Whatever else reaches the Worker, as the assets would answer it
app.notFound(c =>
  c.env.ASSETS.fetch(c.req.raw)
)
