// Pins, marks, going, reports, device links, UNH email verification, and your things kept for you (docs/social.md): the
// social procedures (api.mts), every write a command checked here and run against D1 as the device by its id and
// secret, borne as a bearer token or, where the device's own storage has lost them, by the cookie the Worker keeps them
// in (session.mts). A device's first command sets its secret, as the reminders object does, and makes it a person of
// its own; linking, approved on a device of another person, alone moves it to that person. Reads are public, and answer
// what the asking device has to do with a pin when it asks as itself. Every pin is read back as one Pin
// (src/social/event.mts); one whose time is to pick takes marks until its host sets a time, which asks those who marked
// it "Going?" (src/social/marks.mts, src/social/ask.mts)

import { type SQL, and, eq, gt, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/d1"
import * as v from "valibot"
import { type Pin, type Time, LINGER, LONG, MAX_SPOTS, MAX_TIMES, PINS_AHEAD, PIN_ID, SHORT, isOn, pinPath } from "../src/social/event.mts"
import { isSameTime, isUnset, sortedTimes, spanOf, timesToEdit } from "../src/social/marks.mts"
import { askOf } from "../src/social/ask.mts"
import { LINK_TTL, codeOf, parseCode } from "../src/social/link.mts"
import { SITE } from "../src/shell/pages.mts"
import { type Verified, CODE_TRIES, CODE_TTL, RESEND_AFTER, TOKEN, parseCode as parseEmailed, verifyUrl } from "../src/social/email.mts"
import { DAY, Day, HOUR, dayStart } from "../src/shared/time.mts"
import type { Env } from "./env.mts"
import { type Call, call, limit, parsed, refused } from "./procedure.mts"
import { send } from "./mail.mts"
import { Subscription, push } from "./push.mts"
import { vapidOf } from "./reminders.mts"
import { codes, deletedPinCreations, devices, emails, going, links, marks, pins, reports, state } from "./schema.mts"
import { type Credential, bearerFrom, credentialFrom } from "./session.mts"
import { type Entries, type Entry, type Key, FEED, SentEntries, absorbedByVersion, joinedByVersion } from "../src/shared/sync.mts"
import { type Format, readKept } from "../src/shared/format.mts"

/** The device asking, and the person it belongs to */
type Who = { device: string, person: string }

/** Reports from distinct devices that hide a pin */
export const HIDE = 2
/** Pins a person may make in a day, and how far ahead and back a pin may be set */
export const MAX_PINS_A_DAY = 10
const FURTHEST = 120 * DAY
/** How many codes may be sent to one address an hour, however many ask, and how long a verified address stays so */
export const SENDS_AN_HOUR = 8
const VERIFIED_FOR = 365 * DAY
const UNH = /^[^\s@]+@(unh\.edu|wildcats\.unh\.edu)$/

/** The social features, each switched off by naming it in SOCIAL_OFF */
export type Feature = "pins" | "link" | "email" | "sync"

/**
 * What a person can be refused for doing what they meant to, as others may have changed the event or the code
 * since: returned, as a value the page shows, not thrown. Each with the status the routes of before answered it with
 * (legacy.mts). A malformed request, a wrong secret, a feature switched off, and too much at once are still thrown
 */
export const REFUSALS = {
  "An event is for the coming weeks":                                  400,
  "Listing an event takes a verified UNH address":                     403,
  "No such event":                                                     404,
  "Not your event":                                                    403,
  "The time's still to pick":                                          409,
  "Full":                                                              409,
  "The time's set":                                                    409,
  "No such time":                                                      400,
  "That time has ended":                                               409,
  "No such code, or it's expired":                                     404,
  "That code expired; show a new one":                                 404,
  "That's this device's own code; approve it on your other device":    409,
  "Already linked; that device has your things":                       409,
  "No code sent from this device; send one":                           404,
  "That code expired; send a new one":                                 404,
  "That code was already used":                                        409,
  "That code is for another address":                                  403,
  "Too many tries; send a new code":                                   403,
  "Not the code":                                                      403,
  "No such link":                                                      404,
  "This link was sent from another device; send a code from this one": 403
} as const

/** Edited to fewer spots than are going, saying how many are */
type Fewer = `${number} are going; spots can't be fewer`
const FEWER = /^\d+ are going; spots can't be fewer$/

export type Refusal = { refused: keyof typeof REFUSALS | Fewer }

/** The status the routes of before answered a refusal's words with, if they're a refusal's (legacy.mts) */
export const statusOfRefusal = (words: string) =>
  Object.hasOwn(REFUSALS, words) ? REFUSALS[words as keyof typeof REFUSALS] : FEWER.test(words) ? 409 : undefined

/** A wrong guess at a code, with how many more the best of the asker's codes for that address still takes */
export type Wrong = { refused: "Not the code", left: number }

const no = (refused: Refusal["refused"]): Refusal =>
  ({ refused })

const hex = (bytes: Uint8Array) =>
  [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("")

const sha256 = async (text: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))

const ID = v.pipe(v.string(), v.regex(PIN_ID))

/**
 * The characters that embed, override, or isolate the direction of text, which typed into an event's words would turn
 * the page's own words after them around wherever they're shown inline
 */
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g

/** Text as a person gives it: without direction controls, trimmed, to a length */
const Text = (max: number) =>
  v.pipe(v.string(), v.transform(text => text.replace(DIRECTION_CONTROLS, "")), v.trim(), v.maxLength(max))
const Instant = v.pipe(v.number(), v.integer())

/** A feature's switch: refused with 503 while it's named in SOCIAL_OFF */
const on = (c: Call, feature: Feature) => {
  if (c.env.SOCIAL_OFF?.split(/[\s,]+/).includes(feature))
    throw refused(`${{ pins: "Events are", link: "Linking devices is", email: "Email verification is", sync: "Keeping your things is" }[feature]} off for now`, 503)
}

/** Only so many commands a minute from one address */
const limited = (c: Call) =>
  limit(c, "Too much from here at once; try again in a minute")

type Asking = { env: Env, req: { header(name: string): string | undefined } }

/** The credential a request bears: as a bearer token, else as the cookie keeps it. byCookie takes the cookie's alone */
const credentialOf = (c: Asking, byCookie = false): Credential | undefined =>
  (byCookie ? undefined : bearerFrom(c.req.header("authorization"))) ?? credentialFrom(c.req.header("cookie"))

/**
 * Who's asking, by a credential: a device's first ask sets its secret and makes it a person of its own; a secret
 * that isn't the one set is refused
 */
const asked = async (env: Env, credential: Credential | undefined): Promise<Who | undefined> => {
  if (!credential)
    return
  const { device, secret } = credential
  await drizzle(env.DB).insert(devices).values({ id: device, secret: await sha256(secret), person: device, created: Date.now() }).onConflictDoNothing()
  return whoIs(env, credential)
}

/** Who a credential is, if it's a device's whose secret is the one set, without making it one */
const whoIs = async (env: Env, { device, secret }: Credential): Promise<Who | undefined> => {
  const [row] = await drizzle(env.DB).select({ secret: devices.secret, person: devices.person }).from(devices).where(eq(devices.id, device))
  return row?.secret === await sha256(secret) ? { device, person: row.person } : undefined
}

/** Asked as the device the request bears, else refused with 401; the cookie that keeps its credential is set, or renewed, with the answer (api.mts) */
const asDevice = async (c: Call): Promise<Who> => {
  const credential = credentialOf(c)
  const who = await asked(c.env, credential)
  if (!who)
    throw refused("Not this device's", 401)
  c.set("credential", credential)
  return who
}

/** Asked as the device the request bears, if it is one, which a read is answered more fully for */
const maybeDevice = (c: Call) =>
  asked(c.env, credentialOf(c))

//#region Pins

type Row = typeof pins.$inferSelect
type Db = ReturnType<typeof drizzle>

/** A verified UNH address of a person, if they hold one */
const verifiedOf = async (db: Db, person: string, now: number) =>
  (await db.select({ address: emails.address }).from(emails).where(and(eq(emails.person, person), gt(emails.verified, now - VERIFIED_FOR))))[0]?.address

/** How many marked each time of some pins, by pin */
const marksOf = async (db: Db, rows: readonly Row[]) => {
  const byPin = new Map<string, number[]>(rows.map(row => [row.id, row.times.map(() => 0)]))
  const picking = rows.filter(row => row.times.length).map(row => row.id)
  const counted = picking.length
    ? await db.select({ pin: marks.pin, time: marks.time, n: sql<number>`count(*)` }).from(marks).where(inArray(marks.pin, picking)).groupBy(marks.pin, marks.time)
    : []
  for (const { pin, time, n } of counted) {
    const counts = byPin.get(pin)
    if (counts && time in counts)
      counts[time] = n
  }
  return byPin
}

/** A pin as everyone reads it, and as the asking device has it */
const pinOf = (row: Row, counts: number[], going: number, mine?: { yours: boolean, isGoing: boolean, marked: number[] }): Pin => ({
  id:          row.id,
  title:       row.title,
  start:       row.start,
  end:         row.end,
  place:       row.place ?? undefined,
  where:       row.where,
  source:      "pin",
  url:         SITE + pinPath(row.id),
  description: row.description,
  visibility:  row.visibility,
  times:       row.times,
  marks:       counts,
  ...row.chosen !== null && { chosen: row.chosen },
  going,
  ...row.spots !== null && { spots: row.spots },
  ...mine
})

/** Pins' rows with how many are going, and no row for one hidden by reports; `where` picks them */
const rowsWhere = (db: Db, where: SQL) =>
  db.select({
    row:     pins,
    going:   sql<number>`(select count(*) from ${going} where ${going.pin} = ${pins.id})`,
    reports: sql<number>`(select count(*) from ${reports} where ${reports.pin} = ${pins.id})`
  }).from(pins).where(where)

/** Whether a pin's row is one to show: not hidden by reports, nor over by LINGER, as the lists and the prune have it */
const isShown = (found: { row: Row, reports: number } | undefined, now: number): found is { row: Row, reports: number } =>
  found !== undefined && found.reports < HIDE && found.row.end > now - LINGER

/** What a device has to do with some pins, by pin: whether each is its person's, whether it's going, and what it marked */
const minesOf = async (db: Db, rows: readonly Row[], who: Who) => {
  const ids = rows.map(row => row.id)
  const [goingTo, marked] = ids.length ? await Promise.all([
    db.select({ pin: going.pin }).from(going).where(and(inArray(going.pin, ids), eq(going.device, who.device))),
    db.select({ pin: marks.pin, time: marks.time }).from(marks).where(and(inArray(marks.pin, ids), eq(marks.device, who.device)))
  ]) : [[], []]
  const isGoing = new Set(goingTo.map(({ pin }) => pin))
  return new Map(rows.map(row => [row.id, {
    yours:   row.person === who.person,
    isGoing: isGoing.has(row.id),
    marked:  marked.filter(({ pin }) => pin === row.id).map(({ time }) => time).sort((a, b) => a - b)
  }]))
}

/** A pin as read, with everything a Pin says, or none while there's no such pin to show */
const readPin = async (db: Db, id: string, who: Who | undefined): Promise<Pin | undefined> => {
  const [found] = await rowsWhere(db, eq(pins.id, id))
  if (!isShown(found, Date.now()))
    return
  const [counts, mine] = await Promise.all([marksOf(db, [found.row]), who && minesOf(db, [found.row], who)])
  return pinOf(found.row, counts.get(id)!, found.going, mine?.get(id))
}

const Candidate = v.pipe(v.object({ start: Instant, end: Instant }), v.check(time => time.end > time.start, "A time ends after it starts"))

/**
 * A pin as made, under an id the device made, so the same command again is the same pin: one time, which makes an
 * ordinary event, or up to three to pick from
 */
const NewPin = v.object({
  id:          ID,
  title:       v.pipe(Text(SHORT), v.minLength(1)),
  description: Text(LONG),
  place:       v.pipe(Text(SHORT), v.minLength(1)),
  where:       Text(SHORT),
  times:       v.pipe(
    v.array(Candidate), v.minLength(1, "A time"), v.maxLength(MAX_TIMES, `At most ${MAX_TIMES} times`),
    v.check(times => times.every((time, i) => times.findIndex(other => isSameTime(time, other)) === i), "Each time once")
  ),
  spots:       v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_SPOTS))),
  visibility:  v.picklist(["link", "public"])
})
type NewPin = v.InferOutput<typeof NewPin>

/** A pin as its host edits it: what it's made with, under its id */
const EditedPin = v.omit(NewPin, ["id"])

/**
 * Why a pin can't be as given, if it can't: times given, which an edit gives only where they're new, are for the
 * coming weeks, and only a verified UNH address lists it
 */
const refusalOf = async (db: Db, who: Who, times: readonly Time[] | undefined, visibility: NewPin["visibility"], now: number) => {
  if (times && (times[0].start < now - DAY || times.at(-1)!.start > now + FURTHEST))
    return no("An event is for the coming weeks")
  if (visibility === "public" && !await verifiedOf(db, who.person, now))
    return no("Listing an event takes a verified UNH address")
}

const makePin = async (made: v.InferInput<typeof NewPin>): Promise<Pin | Refusal> => {
  const c = call()
  on(c, "pins")
  await limited(c)
  const { times: given, spots, ...pin } = parsed(NewPin, made)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const now = Date.now()
  const times = sortedTimes(given)
  const refusal = await refusalOf(db, who, times, pin.visibility, now)
  if (refusal)
    return refusal
  // Made only within the day's limit, in the one statement that counts, so two made at once can't both take the last
  // slot, and as whoever the device belongs to the moment it's written, as a link meanwhile moves its pins. Counted
  // are the person's pins made in the last day, those since deleted or pruned too (PIN-27)
  const { start, end } = spanOf(times)
  const recent = now - DAY
  const owner = sql`(select "person" from "devices" where "id" = ${who.device})`
  await db.run(sql`insert into "pins" ("id", "person", "title", "description", "place", "where", "start", "end", "times", "spots", "visibility", "created")
    select ${pin.id}, ${devices.person}, ${pin.title}, ${pin.description}, ${pin.place}, ${pin.where}, ${start}, ${end},
      ${JSON.stringify(times.length > 1 ? times : [])}, ${spots ?? null}, ${pin.visibility}, ${now}
    from ${devices} where ${devices.id} = ${who.device}
    and (select count(*) from ${pins} where ${pins.person} = ${devices.person} and ${pins.created} > ${recent})
      + (select count(*) from ${deletedPinCreations} where ${deletedPinCreations.person} = ${devices.person}
        and ${deletedPinCreations.created} > ${recent}) < ${MAX_PINS_A_DAY}
    on conflict do nothing`)
  const [row] = await db.select({ person: pins.person, own: sql<number>`${pins.person} = ${owner}` }).from(pins).where(eq(pins.id, pin.id))
  // Refused, not too much at once (429), which a page takes for a failure to try again soon. One made already,
  // asked again as when its answer was lost, is there to read however full the day is
  if (!row)
    throw refused(`At most ${MAX_PINS_A_DAY} events a day`, 403)
  if (!row.own)
    throw refused("That id is another's", 409)
  return await readPin(db, pin.id, { ...who, person: row.person }) ?? no("No such event")
}

const Days = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(PINS_AHEAD))

/**
 * The pins on a Durham day, or on some days from it, soonest first: the public ones, and for a device asking as itself,
 * its person's and those it's going to, link-only or not, as it has them, so their host and guests find them again.
 * Asked without making the device one, as a read alone never does
 */
const pinsFrom = async (from: string, count = 1): Promise<Pin[]> => {
  const c = call()
  on(c, "pins")
  const day = parsed(Day, from)
  const days = parsed(Days, count)
  const credential = credentialOf(c)
  const who = credential && await whoIs(c.env, credential)
  const db = drizzle(c.env.DB)
  const now = Date.now()
  const listed = who
    ? or(eq(pins.visibility, "public"), eq(pins.person, who.person), inArray(pins.id, db.select({ pin: going.pin }).from(going).where(eq(going.device, who.device))))!
    : eq(pins.visibility, "public")
  const found = (await rowsWhere(db, and(listed, lt(pins.start, dayStart(day) + days * DAY), gt(pins.end, dayStart(day) - LINGER))!))
    .filter(({ reports }) => reports < HIDE)
  const rows = found.map(({ row }) => row)
  const [counts, mine] = await Promise.all([marksOf(db, rows), who && minesOf(db, rows, who)])
  return found.map(({ row, going }) => pinOf(row, counts.get(row.id)!, going, mine?.get(row.id))).filter(pin => isOn(pin, day, now, days)).sort((a, b) => a.start - b.start)
}

/** A pin by its id, as the asking device has it, or none while there's no such pin to show */
const pin = async (id: string): Promise<Pin | undefined> => {
  const c = call()
  on(c, "pins")
  return readPin(drizzle(c.env.DB), parsed(ID, id), await maybeDevice(c))
}

/**
 * The pins whose times this device marked, still to have one set, as it has them, soonest first: what asks it "Going?"
 * once its host sets a time, which You lists. None for a device that's asked nothing
 */
const asks = async (): Promise<Pin[]> => {
  const c = call()
  on(c, "pins")
  const who = await maybeDevice(c)
  if (!who)
    return []
  const db = drizzle(c.env.DB)
  const marked = db.selectDistinct({ pin: marks.pin }).from(marks).where(eq(marks.device, who.device))
  const found = (await rowsWhere(db, and(inArray(pins.id, marked), gt(pins.end, Date.now() - LINGER))!))
    .filter(({ row, reports }) => reports < HIDE && isUnset(row))
  const read = await Promise.all(found.map(({ row }) => readPin(db, row.id, who)))
  return read.filter(pin => pin !== undefined).sort((a, b) => a.start - b.start)
}

/**
 * A command on one pin, by its id, as the device: run as the pin's host if `byHost`, else as anyone, with the pin's
 * row, for one that's there and not hidden
 */
const onPin = async (c: Call, id: string, byHost: boolean): Promise<{ row: Row, who: Who, db: Db } | Refusal> => {
  const pin = parsed(ID, id)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const [found] = await rowsWhere(db, eq(pins.id, pin))
  if (!isShown(found, Date.now()))
    return no("No such event")
  if (byHost && found.row.person !== who.person)
    return no("Not your event")
  return { row: found.row, who, db }
}

const Index = v.pipe(v.number(), v.integer(), v.minValue(0))

/** Going, or not, once there's a time, taking a spot where there are spots, if one's left */
const setGoing = async (id: string, wants: boolean): Promise<Pin | Refusal> => {
  const c = call()
  on(c, "pins")
  await limited(c)
  parsed(v.boolean(), wants)
  const found = await onPin(c, id, false)
  if ("refused" in found)
    return found
  const { row, who, db } = found
  if (isUnset(row))
    return no("The time's still to pick")
  if (!wants)
    await db.delete(going).where(and(eq(going.pin, row.id), eq(going.device, who.device)))
  else
    await db.run(sql`insert into ${going} ("pin", "device") select ${row.id}, ${who.device} where ${row.spots === null ? sql`1` : sql`(select count(*) from ${going} where ${going.pin} = ${row.id}) < ${row.spots}`} on conflict do nothing`)
  const pin = (await readPin(db, row.id, who))!
  return wants && !pin.isGoing ? no("Full") : pin
}

/**
 * A mark on a time, or none, which says the time works for this device; with a push subscription, so it's asked
 * "Going?" if the host sets that time
 */
const mark = async (id: string, at: number, isMarked: boolean, pushed?: v.InferInput<typeof Subscription>): Promise<Pin | Refusal> => {
  const c = call()
  on(c, "pins")
  await limited(c)
  const time = parsed(Index, at)
  const marked = parsed(v.boolean(), isMarked)
  const subscription = parsed(v.optional(Subscription), pushed)
  const found = await onPin(c, id, false)
  if ("refused" in found)
    return found
  const { row, who, db } = found
  if (!isUnset(row))
    return no("The time's set")
  if (time >= row.times.length)
    return no("No such time")
  await db.batch([
    marked
      ? db.insert(marks).values({ pin: row.id, device: who.device, time }).onConflictDoNothing()
      : db.delete(marks).where(and(eq(marks.pin, row.id), eq(marks.device, who.device), eq(marks.time, time))),
    ...subscription ? [db.update(devices).set({ push: subscription }).where(eq(devices.id, who.device))] : []
  ])
  return (await readPin(db, row.id, who))!
}

/** Asks each device that marked a pin's time, now set, "Going?", where it gave a subscription, forgetting those gone */
const ask = async (env: Env, db: Db, pin: Pin) => {
  const vapid = vapidOf(env)
  if (!vapid || pin.chosen === undefined)
    return
  const asked = await db.select({ id: devices.id, push: devices.push }).from(marks).innerJoin(devices, eq(devices.id, marks.device))
    .where(and(eq(marks.pin, pin.id), eq(marks.time, pin.chosen), isNotNull(devices.push)))
  const message = JSON.stringify(askOf(pin))
  const now = Date.now()
  await Promise.all(asked.map(async ({ id, push: subscription }) => {
    const { kind } = await push(subscription!, message, vapid, { ttl: Math.max(60, (pin.start - now) / 1000), topic: pin.id.slice(0, 32) }, now / 1000)
    if (kind === "gone")
      await db.update(devices).set({ push: null }).where(eq(devices.id, id))
  }))
}

/** The host sets one of the times, which makes it an ordinary event, and asks whoever marked it */
const setTime = async (id: string, at: number): Promise<Pin | Refusal> => {
  const c = call()
  on(c, "pins")
  await limited(c)
  const time = parsed(Index, at)
  const found = await onPin(c, id, true)
  if ("refused" in found)
    return found
  const { row, who, db } = found
  if (!isUnset(row))
    return no("The time's set")
  if (time >= row.times.length)
    return no("No such time")
  // A time that's over is none to set: the event would be past as it's set, its marks asked "Going?" of nothing
  const chosen = row.times[time]
  if (chosen.end <= Date.now())
    return no("That time has ended")
  await db.update(pins).set({ ...chosen, chosen: time }).where(eq(pins.id, row.id))
  const pin = await readPin(db, row.id, who)
  if (!pin)
    return no("No such event")
  await ask(c.env, db, pin)
  return pin
}

/**
 * The host edits what an event says, its spots, who can find it, and its times, checked as when it was made. Times
 * as they were change nothing of its marks, its set time or who's going. One time makes it an ordinary event at that
 * time, keeping who's going; several are to pick from again, each mark kept where its time is, and nobody going.
 * Spots never drop below those going, checked by each statement of the batch, so a Going taken meanwhile can't be
 * overrun
 */
const editPin = async (id: string, given: v.InferInput<typeof EditedPin>): Promise<Pin | Refusal> => {
  const c = call()
  on(c, "pins")
  await limited(c)
  const { times: unsorted, spots = null, ...edited } = parsed(EditedPin, given)
  const found = await onPin(c, id, true)
  if ("refused" in found)
    return found
  const { row, who, db } = found
  const times = sortedTimes(unsorted)
  const was = timesToEdit(row)
  const isSame = times.length === was.length && times.every((time, i) => isSameTime(time, was[i]))
  const refusal = await refusalOf(db, who, isSame ? undefined : times, edited.visibility, Date.now())
  if (refusal)
    return refusal
  const isPicking = !isSame && times.length > 1
  /** Each mark's time kept to pick from, by its index before and after */
  const kept = isPicking ? row.times.flatMap((time, before) => { const after = times.findIndex(other => isSameTime(time, other)); return after < 0 ? [] : [[before, after] as const] }) : []
  const fits = spots === null || isPicking ? sql`1` : sql`(select count(*) from ${going} where ${going.pin} = ${row.id}) <= ${spots}`
  const [updated] = await db.batch([
    db.update(pins)
      .set({ ...edited, spots, ...!isSame && (isPicking ? { ...spanOf(times), times, chosen: null } : { ...times[0], times: [], chosen: null }) })
      .where(and(eq(pins.id, row.id), fits)).returning({ id: pins.id }),
    ...isSame ? [] : isPicking ? [
      db.delete(marks).where(and(eq(marks.pin, row.id), notInArray(marks.time, kept.map(([before]) => before)))),
      // Moved by way of negative indices, as no two of a device's marks may be on one time midway
      ...kept.some(([before, after]) => before !== after) ? [
        db.update(marks).set({ time: sql`-1 - case ${marks.time} ${sql.join(kept.map(([before, after]) => sql`when ${before} then ${after}`), sql` `)} end` }).where(eq(marks.pin, row.id)),
        db.update(marks).set({ time: sql`-1 - ${marks.time}` }).where(and(eq(marks.pin, row.id), lt(marks.time, 0)))
      ] : [],
      db.delete(going).where(eq(going.pin, row.id))
    ] : [db.delete(marks).where(and(eq(marks.pin, row.id), fits))]
  ])
  if (!updated.length) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(going).where(eq(going.pin, row.id))
    return { refused: `${n} are going; spots can't be fewer` }
  }
  return (await readPin(db, row.id, who))!
}

/**
 * Everything of a pin, dropped together, each made within the last day kept as a count against its person's limit
 * until that day is up (schema.mts's deleted_pin_creations)
 */
const dropPins = (db: Db, where: SQL, now: number) => {
  const ids = db.select({ id: pins.id }).from(pins).where(where)
  return [
    db.insert(deletedPinCreations).select(db.select({
      id: sql<number>`null`.as("id"), person: pins.person, created: pins.created
    }).from(pins).where(and(where, gt(pins.created, now - DAY)))),
    db.delete(going).where(inArray(going.pin, ids)),
    db.delete(marks).where(inArray(marks.pin, ids)),
    db.delete(reports).where(inArray(reports.pin, ids)),
    db.delete(pins).where(where)
  ] as const
}

const deletePin = async (id: string): Promise<Refusal | undefined> => {
  const c = call()
  on(c, "pins")
  const found = await onPin(c, id, true)
  if ("refused" in found)
    return found
  await found.db.batch(dropPins(found.db, eq(pins.id, found.row.id), Date.now()))
}

const report = async (id: string): Promise<{ hidden: boolean } | Refusal> => {
  const c = call()
  on(c, "pins")
  await limited(c)
  const found = await onPin(c, id, false)
  if ("refused" in found)
    return found
  const { row, who, db } = found
  await db.insert(reports).values({ pin: row.id, device: who.device }).onConflictDoNothing()
  const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(reports).where(eq(reports.pin, row.id))
  return { hidden: n >= HIDE }
}

//#endregion

//#region Linking devices

/** A row of your things as D1 keeps it: its value and marks as JSON */
type StateRow = { key: string, value: string, at: number, by: string, wrote: number, items: string | null }

/** How many times a write of your things is tried against rows that change as it's made */
const TRIES = 16

const entriesOf = (rows: StateRow[]): Entries =>
  Object.fromEntries(rows.map(({ key, value, items, ...stamp }) => [key, { ...stamp, value: JSON.parse(value) as unknown, ...items !== null && { items: JSON.parse(items) as Entry["items"] } }]))

/** An entry as a row's columns: value, stamp, writer, writer's own stamp, and marks */
const columnsOf = ({ value, at, by, wrote, items }: Entry) =>
  ({ value: JSON.stringify(value), at, by, wrote: wrote ?? at, items: items ? JSON.stringify(items) : null })

/** Whether the row of a person's key in `table` (as the statement names it) is the one given, column by column */
const isRow = (table: string, row: Omit<StateRow, "key">) => {
  const column = (name: string) => sql.raw(`${table}."${name}"`)
  return sql`${column("value")} = ${row.value} and ${column("at")} = ${row.at} and ${column("by")} = ${row.by} and ${column("wrote")} = ${row.wrote} and ${column("items")} is ${row.items}`
}

/** A person's things as rows, as kept, of the person `whose` names */
const thingsWhere = (db: Db, whose: SQL) =>
  db.select({ key: state.key, value: sql<string>`"state"."value"`, at: state.at, by: state.by, wrote: state.wrote, items: sql<string | null>`"state"."items"` }).from(state).where(whose)

/**
 * A key of a person's written as an entry, where the row there is still the one read (`was`), or there's still none
 * where none was read: what's written is worked out from what was read (src/shared/sync.mts), so it's never written
 * over a row that's changed since, which is read and worked out again instead. Answers the key where it's written
 */
const writtenOver = (db: Db, person: SQL, key: string, entry: Entry, was: StateRow | undefined) => {
  const { value, at, by, wrote, items } = columnsOf(entry)
  return db.insert(state).values({ person, key, value: sql`${value}`, at, by, wrote, items: sql`${items}` })
    .onConflictDoUpdate({
      target:   [state.person, state.key],
      set:      { value: sql`excluded."value"`, at, by, wrote, items: sql`excluded."items"` },
      setWhere: was ? isRow(`"state"`, was) : sql`false`
    })
    .returning({ key: state.key })
}

/** A person's things as rows, by key */
const rowsOf = async (db: Db, person: string) =>
  new Map((await thingsWhere(db, eq(state.person, person))).map(row => [row.key, row]))

/**
 * What moves one person's things to another's, as they're read now, as statements of the caller's one batch: each key
 * of theirs written as the two join (joinedByVersion in src/shared/sync.mts: the newer by version and then by stamp, and
 * of a list both have, both), and their row dropped, each only where both rows are still as read. A write by one of
 * their devices meanwhile is made as whoever the device belongs to the moment it's written (syncState), so it lands on
 * one side or the other; where it changed a row read here, that key is left to be moved again (`joinedThings`)
 */
const thingsMoved = async (db: Db, was: string, into: string) => {
  const [theirs, ours] = await Promise.all([rowsOf(db, was), rowsOf(db, into)])
  const kept = entriesOf([...ours.values()])
  const next = joinedByVersion(kept, entriesOf([...theirs.values()]))
  return [...theirs].flatMap(([key, row]) => {
    const now = next[key] === kept[key] ? ours.get(key)! : { key, ...columnsOf(next[key]) }
    return [
      ...next[key] === kept[key] ? [] : [writtenOver(db, sql`${into}`, key, next[key], ours.get(key))],
      db.delete(state).where(and(eq(state.person, was), eq(state.key, key), isRow(`"state"`, row),
        sql`exists (select 1 from "state" as "into" where "into"."person" = ${into} and "into"."key" = ${key} and ${isRow(`"into"`, now)})`))
    ]
  })
}

/** Moves what's left of one person's things to another's, again for as long as rows change as it's done */
const joinedThings = async (db: Db, was: string, into: string) => {
  for (let tries = 0; tries < TRIES; tries++) {
    const moving = await thingsMoved(db, was, into)
    if (!moving.length)
      return
    await db.batch(moving as [typeof moving[number], ...typeof moving])
  }
  console.error("[link] things left to move", was, into)
}

/**
 * Everything of one person moved to another, as linking a device does, in the caller's one batch: its devices, pins,
 * addresses, and things (thingsMoved, read just before; any left once it's done are moved by `joinedThings`)
 */
const join = (db: Db, was: string, into: string) => [
  db.update(devices).set({ person: into }).where(eq(devices.person, was)),
  db.update(pins).set({ person: into }).where(eq(pins.person, was)),
  db.update(deletedPinCreations).set({ person: into }).where(eq(deletedPinCreations.person, was)),
  db.update(emails).set({ person: into }).where(eq(emails.person, was))
] as const

/**
 * The new device asks for a code, which it shows; the device that has the identity approves it, which moves the new
 * device, and everything of the person it was, to the approver's person
 */
const linkCode = async () => {
  const c = call()
  on(c, "link")
  await limited(c)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const now = Date.now()
  const code = parseCode(codeOf(crypto.getRandomValues(new Uint8Array(8))))!
  await db.batch([
    db.delete(links).where(lt(links.expires, now)),
    db.insert(links).values({ code, device: who.device, expires: now + LINK_TTL })
  ])
  return { code, expires: now + LINK_TTL }
}

const Code = v.pipe(v.string(), v.transform(parseCode), v.string("Not a code"))

/**
 * A code another device shows, approved: refused, saying which, where it's this device's own, its device is already
 * this person's, or it's been used or has expired
 */
const approve = async (shown: string): Promise<{ linked: true } | Refusal> => {
  const c = call()
  on(c, "link")
  await limited(c)
  const code = parsed(Code, shown)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const [link] = await db.select().from(links).where(eq(links.code, code))
  if (!link)
    return no("No such code, or it's expired")
  if (link.device === who.device)
    return no("That's this device's own code; approve it on your other device")
  const [other] = await db.select({ person: devices.person }).from(devices).where(eq(devices.id, link.device))
  if (other?.person === who.person)
    return no("Already linked; that device has your things")
  if (link.linked)
    return no("That code was already used")
  if (!other || link.expires <= Date.now())
    return no("That code expired; show a new one")
  await db.batch([...join(db, other.person, who.person), db.update(links).set({ linked: true }).where(eq(links.code, link.code)), ...await thingsMoved(db, other.person, who.person)])
  await joinedThings(db, other.person, who.person)
  return { linked: true }
}

/**
 * The new device asks whether its code has been approved, and whether it's expired by the Worker's clock, the one a
 * code's time is kept by, whatever the device's says; or none for a code that isn't its own, or is long gone
 */
const linked = async (shown: string): Promise<{ linked: boolean, expires: number, expired: boolean } | undefined> => {
  const c = call()
  on(c, "link")
  const code = parsed(Code, shown)
  const who = await maybeDevice(c)
  if (!who)
    throw refused("Not this device's", 401)
  const [link] = await drizzle(c.env.DB).select({ linked: links.linked, expires: links.expires }).from(links).where(and(eq(links.code, code), eq(links.device, who.device)))
  return link && { ...link, expired: !link.linked && link.expires <= Date.now() }
}

//#endregion

//#region Email

const Address = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.maxLength(120), v.regex(UNH, "A UNH address: @unh.edu or @wildcats.unh.edu"))
const Typed = v.pipe(v.string(), v.maxLength(20), v.transform(parseEmailed), v.string("A code is six digits"))
const Token = v.pipe(v.string(), v.regex(TOKEN, "Not a link of ours"))

type Sent = typeof codes.$inferSelect

/** Where a code stands: good to use, spent by its use or a sibling's, past its time, or out of guesses */
const standingOf = (row: Sent, now: number) =>
  row.spent !== null ? "used" : row.sent + CODE_TTL <= now ? "expired" : row.tries >= CODE_TRIES ? "tries" : "good"

/** Whether a person holds an address verified within the year */
const holds = async (db: Db, person: string, address: string, now: number) =>
  (await db.select({ address: emails.address }).from(emails).where(and(eq(emails.address, address), eq(emails.person, person), gt(emails.verified, now - VERIFIED_FOR)))).length > 0

/**
 * Sends a six-digit code to a UNH address, for a device of the person asking to type back, and a link to it, which
 * verifies only on those devices too. Each send is a code of its own, so one asked for before, arriving late, still
 * works for its own CODE_TTL. A device sends to an address once every RESEND_AFTER, and an address is sent no more
 * than SENDS_AN_HOUR, however many ask, so nobody's inbox is flooded. The first is thrown as too much at once, as it
 * passes in seconds; the second as refused, which a page shows in its words rather than as a failure to try again soon
 */
const sendCode = async (given: string) => {
  const c = call()
  on(c, "email")
  await limited(c)
  const address = parsed(Address, given)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const now = Date.now()
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0")
  const token = hex(crypto.getRandomValues(new Uint8Array(16)))
  const hashed = await sha256(token)
  // Written only within both limits, in one statement, so sends at once can't each pass them between a read and a write
  const { meta } = await db.run(sql`insert into ${codes} ("address", "device", "code", "token", "sent")
    select ${address}, ${who.device}, ${await sha256(code)}, ${hashed}, ${now}
    where (select count(*) from ${codes} where "address" = ${address} and "sent" > ${now - HOUR}) < ${SENDS_AN_HOUR}
      and not exists (select 1 from ${codes} where "address" = ${address} and "device" = ${who.device} and "sent" > ${now - RESEND_AFTER})`)
  if (meta.changes === 0) {
    const recent = await db.select({ device: codes.device, sent: codes.sent }).from(codes).where(and(eq(codes.address, address), gt(codes.sent, now - HOUR)))
    if (recent.length < SENDS_AN_HOUR || recent.some(({ device, sent }) => device === who.device && sent > now - RESEND_AFTER))
      throw refused("Just sent; try again in a few seconds", 429)
    throw refused(`Too many codes sent to that address; try again in ${Math.ceil((Math.min(...recent.map(({ sent }) => sent)) + HOUR - now) / 60_000)} min`, 403)
  }
  try {
    await send(c.env, {
      to:      address,
      subject: `${code} is your notunh code`,
      text:    `${code}\n\nYour notunh code, good for ${CODE_TTL / 60_000} minutes. Or open this on the device that asked:\n${verifyUrl(SITE, address, token)}\n\nNot you? Ignore this.`
    })
  }
  catch (error) {
    // Never sent, so it's no code at all, and counts toward no limit
    await db.delete(codes).where(eq(codes.token, hashed))
    console.error("[mail]", (error as { code?: string }).code ?? error)
    throw refused("Couldn't send the code; try again later", 502)
  }
  return { sent: true, at: now, expires: now + CODE_TTL, again: now + RESEND_AFTER }
}

/**
 * A code that matched, used by the asking device's person: refused if it's past its time, or out of guesses where it
 * was typed, as a link's token can't be guessed; else claimed as spent, so of two uses at once only one verifies, and
 * one spent already is said to be, or that its address is verified already where it is. Every other code its person's
 * devices were sent for the address is spent with it; another person's are theirs to use still. An address another
 * person verified is this person's from now, as whoever read the inbox last holds it, but nothing else moves: only
 * approving a link code (`approve`) ever moves a device to another person
 */
const use = async (db: Db, who: Who, row: Sent, now: number, guessed: boolean): Promise<Verified | Refusal> => {
  const { address } = row
  if (row.spent === null && row.sent + CODE_TTL <= now)
    return no("That code expired; send a new one")
  if (row.spent === null && guessed && row.tries >= CODE_TRIES)
    return no("Too many tries; send a new code")
  const claimed = row.spent === null && (await db.update(codes).set({ spent: now }).where(and(eq(codes.id, row.id), isNull(codes.spent))).returning({ id: codes.id })).length > 0
  if (!claimed)
    return await holds(db, who.person, address, now) ? { verified: address, already: true } : no("That code was already used")
  const { person } = who
  const theirs = db.select({ id: devices.id }).from(devices).where(eq(devices.person, who.person))
  try {
    await db.batch([
      db.update(codes).set({ spent: now }).where(and(eq(codes.address, address), isNull(codes.spent), inArray(codes.device, theirs))),
      db.insert(emails).values({ address, person, verified: now }).onConflictDoUpdate({ target: emails.address, set: { person, verified: now } })
    ])
  }
  catch (error) {
    await db.update(codes).set({ spent: null }).where(and(eq(codes.id, row.id), eq(codes.spent, now)))
    throw error
  }
  return { verified: address, already: false }
}

/**
 * A code typed back on a device of the person whose device asked for it, checked against every code they were sent
 * in the last day: one for this address verifies it, as it stands; one for another address is said to be. Each guess
 * first takes a try of each of their codes still good, in one write, so guesses at once are checked no more than
 * CODE_TRIES times between them; a code of theirs gives them back, and a wrong one is answered with the guesses the
 * best of those for this address still takes, so mistyping once costs one of five, never the code
 */
const verify = async (given: string, typed: string): Promise<Verified | Refusal | Wrong> => {
  const c = call()
  on(c, "email")
  await limited(c)
  const address = parsed(Address, given)
  const code = parsed(Typed, typed)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const now = Date.now()
  const sent = (await db.select({ codes }).from(codes).innerJoin(devices, eq(devices.id, codes.device)).where(and(eq(devices.person, who.person), gt(codes.sent, now - DAY)))).map(({ codes }) => codes)
  const good = sent.filter(row => standingOf(row, now) === "good").map(({ id }) => id)
  const tried = good.length === 0 ? [] : await db.update(codes).set({ tries: sql`${codes.tries} + 1` })
    .where(and(inArray(codes.id, good), lt(codes.tries, CODE_TRIES))).returning({ id: codes.id, address: codes.address, tries: codes.tries })
  const hash = await sha256(code)
  const matched = sent.find(row => row.code === hash && row.address === address) ?? sent.find(row => row.code === hash)
  if (matched) {
    if (tried.length > 0)
      await db.update(codes).set({ tries: sql`${codes.tries} - 1` }).where(inArray(codes.id, tried.map(({ id }) => id)))
    if (matched.address !== address)
      return no("That code is for another address")
    // A code still good whose tries other guesses took meanwhile is out of them
    return use(db, who, tried.some(({ id }) => id === matched.id) ? matched : { ...matched, tries: CODE_TRIES }, now, true)
  }
  const left = Math.max(0, ...tried.filter(row => row.address === address).map(({ tries }) => CODE_TRIES - tries))
  if (left > 0)
    return { refused: "Not the code", left }
  const standings = new Set(sent.filter(row => row.address === address).map(row => standingOf(row, now)))
  return no(
    standings.has("good") || standings.has("tries") ? "Too many tries; send a new code"
      : standings.has("expired") ? "That code expired; send a new one"
      : standings.has("used") ? "That code was already used"
      : "No code sent from this device; send one"
  )
}

/**
 * A code's link, opened on the device that asked for it or one linked to it, which verifies it as the code typed there
 * would, within the same time and once. Anywhere else, as a link forwarded, it's refused and left as it was, so
 * nobody's device is ever verified, or joined to anyone, by a link someone else asked for; one already verified for the
 * address is said to be
 */
const verifyLink = async (given: string, link: string): Promise<Verified | Refusal> => {
  const c = call()
  on(c, "email")
  await limited(c)
  const address = parsed(Address, given)
  const token = parsed(Token, link)
  const who = await asDevice(c)
  const db = drizzle(c.env.DB)
  const now = Date.now()
  const [row] = await db.select().from(codes).where(eq(codes.token, await sha256(token)))
  if (row?.address !== address)
    return no("No such link")
  const [asker] = await db.select({ person: devices.person }).from(devices).where(eq(devices.id, row.device))
  if (asker?.person === who.person)
    return use(db, who, row, now, false)
  return await holds(db, who.person, address, now) ? { verified: address, already: true } : no("This link was sent from another device; send a code from this one")
}

//#endregion

//#region Your things, kept for you

/**
 * Your things, kept for your person: what this device has written since it last asked, taken in by the Worker's clock
 * (absorbedByVersion in src/shared/sync.mts: never a write of an older version over a newer one's, and then as
 * bruh/merge's `absorbed` takes it, no stamp later than now, a device's stamps taken back by as far as its clock ran
 * ahead when it asked, and a device's own rewrite never lost to its earlier write; and of a list, both joined). Each
 * value is kept as its JSON, as a value cleared is null. Answered with all of them as kept, which the device takes in
 * (src/shell/sync.mts). Each row is written as whoever the device belongs to at that moment, and only where it's still
 * the row read, else read and taken in again, so neither a link nor another device's write at the same time loses
 * anything. Asked again, as when the answer was lost, it changes nothing
 */
const syncState = async (given: Entries, at?: number): Promise<Entries> => {
  const c = call()
  on(c, "sync")
  await limited(c)
  const sent = parsed(SentEntries, given)
  const asked = parsed(v.optional(v.pipe(v.number(), v.safeInteger())), at)
  const { device } = await asDevice(c)
  const db = drizzle(c.env.DB)
  const things = () =>
    thingsWhere(db, inArray(state.person, db.select({ person: devices.person }).from(devices).where(eq(devices.id, device))))
  const person = sql`(select "person" from "devices" where "id" = ${device})`
  for (let tries = 0; tries < TRIES; tries++) {
    const rows = await things()
    const kept = entriesOf(rows)
    const next = absorbedByVersion(kept, sent, Date.now(), asked)
    const writes = Object.keys(next).filter(key => next[key] !== kept[key]).map(key => writtenOver(db, person, key, next[key], rows.find(row => row.key === key)))
    if (!writes.length)
      return kept
    const batch = [...writes, things()]
    const answered: unknown[][] = await db.batch(batch as [typeof batch[number], ...typeof batch])
    if (answered.slice(0, -1).every(written => written.length > 0))
      return entriesOf(answered.at(-1) as StateRow[])
  }
  throw refused("Too much at once; try again", 503)
}

/**
 * The device's id and secret from the cookie that keeps them, for a device whose own storage lost them to take back.
 * A browser with none, as on every first visit, is no error, so it's answered with nothing
 */
const session = async (): Promise<Credential | undefined> => {
  const c = call()
  on(c, "sync")
  const credential = credentialOf(c, true)
  const who = await asked(c.env, credential)
  if (!who)
    return undefined
  c.set("credential", credential)
  return credential!
}

//#endregion

/** Who the asking device is: its person, and the UNH address verified for it, if any */
const me = async () => {
  const c = call()
  const who = await maybeDevice(c)
  if (!who)
    throw refused("Not this device's", 401)
  return { person: who.person, verified: await verifiedOf(drizzle(c.env.DB), who.person, Date.now()) ?? null }
}

/** The social procedures, each asked as the device the request bears (api.mts) */
export const social = {
  makePin, pinsFrom, pin, asks, editPin, setGoing, mark, setTime, deletePin, report,
  linkCode, approve, linked, sendCode, verify, verifyLink,
  state: syncState, session, me
}

/** Whether a person holds a verified UNH address, as their calendar feed asks of them (calendar.mts) */
export const isVerifiedPerson = async (db: D1Database, person: string, now: number) =>
  await verifiedOf(drizzle(db), person, now) !== undefined

/**
 * The credential a page of before bears on a read (docs/rollout.md): the device it names in the query, and its
 * secret alone as the bearer token, for a browser the Worker has set no cookie in yet
 */
const olderCredential = (c: Asking & { req: { query(name: string): string | undefined } }): Credential | undefined => {
  const device = c.req.query("device")
  const secret = c.req.header("authorization")?.match(/^Bearer ([\w-]{16,200})$/)?.[1]
  return device && secret && /^[\w-]{16,200}$/.test(device) ? { device, secret } : undefined
}

/**
 * Whether a read is asked by a device, by its credential as a bearer token or the cookie, or as a page of before
 * asks, whose person holds a verified UNH address. Asked without making the device one, as a read alone never does
 */
export const isVerifiedAsker = async (c: Asking & { req: { query(name: string): string | undefined } }) => {
  const credential = credentialOf(c) ?? olderCredential(c)
  const who = credential && await whoIs(c.env, credential)
  return who !== undefined && await verifiedOf(drizzle(c.env.DB), who.person, Date.now()) !== undefined
}

/** A pin anyone may read by its id, or none for an id that isn't one, or a pin gone or hidden */
export const publicPin = (db: D1Database, id: string) =>
  v.is(ID, id) ? readPin(drizzle(db), id, undefined) : Promise.resolve(undefined)

/**
 * The pins of a person's with a time, not long over or hidden: those they made, and those any of their devices is
 * going to, for their calendar feed (calendar.mts)
 */
export const pinsOf = async (db: D1Database, person: string, now: number): Promise<Pin[]> => {
  const theirs = drizzle(db).select({ pin: going.pin }).from(going).innerJoin(devices, eq(devices.id, going.device)).where(eq(devices.person, person))
  const found = await rowsWhere(drizzle(db), and(or(eq(pins.person, person), inArray(pins.id, theirs)), gt(pins.end, now - LINGER))!)
  return found.filter(({ row, reports }) => reports < HIDE && !isUnset(row)).map(({ row, going }) => pinOf(row, [], going))
}

/**
 * The person whose calendar feed a token names, if it names one: the one kept as theirs (src/shared/sync.mts). The
 * key is written into the query as it is in the index's own condition, which SQLite only matches against a constant
 */
export const personOfFeed = async (db: D1Database, token: string) =>
  (await drizzle(db).select({ person: state.person }).from(state).where(and(sql`${state.key} = ${sql.raw(`'${FEED}'`)}`, eq(state.value, token))))[0]?.person

/** What a person keeps under a key that's theirs, as its format reads it: as nothing kept where there's none or newer code wrote it */
export const kept = async <T,>(db: D1Database, person: string, key: Key, by: Format<T>): Promise<T> =>
  readKept(by, (await drizzle(db).select({ value: state.value }).from(state).where(and(eq(state.person, person), eq(state.key, key))))[0]?.value)

/** Drops pins long over, with everything of theirs, counts of pins dropped a day old, link codes expired, and emailed codes a day old, as the nightly prune */
export const pruneSocial = (db: ReturnType<typeof drizzle>, now: number) =>
  [
    ...dropPins(db, lt(pins.end, now - LINGER), now),
    db.delete(deletedPinCreations).where(lte(deletedPinCreations.created, now - DAY)),
    db.delete(links).where(lt(links.expires, now)),
    db.delete(codes).where(lt(codes.sent, now - DAY))
  ]
