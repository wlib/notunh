/// <reference types="node" />
// The social procedures (worker/social.mts): each command as a device by its secret, what anyone reads back, and the
// rules: idempotent pins, marks idempotent per device, nobody going before the host sets a time, only the host sets
// it, edits and deletes, an edit keeps marks on times kept and spots above those going, setting asks those who marked
// that time and nobody else, spots fill, two reports hide, linking moves a device and its pins, codes verify a UNH
// address, and public pins take one

import { expect, vi, afterEach } from "vitest"
import { test, fc } from "@fast-check/vitest"
import { api, app } from "../../worker/api.mts"
import type { Env } from "../../worker/env.mts"
import { HIDE, MAX_PINS_A_DAY, SENDS_AN_HOUR, pruneSocial } from "../../worker/social.mts"
import { drizzle } from "drizzle-orm/d1"
import { CODE_TRIES, CODE_TTL, RESEND_AFTER } from "../../src/social/email.mts"
import type { Message } from "../../worker/mail.mts"
import { type Pin, type Time, PINS_AHEAD } from "../../src/social/event.mts"
import { DAY, addDays } from "../../src/shared/time.mts"
import { sortedTimes, spanOf, timesToEdit } from "../../src/social/marks.mts"
import { type Ask, askOf } from "../../src/social/ask.mts"
import { LINK_TTL, parseCode, shown } from "../../src/social/link.mts"
import { d1, scheduled } from "./d1.mts"
import { type Entries, type Key, MAX_BYTES, SYNCED, takenByVersion, written } from "../../src/shared/sync.mts"
import { versionOf } from "../../src/shared/format.mts"
import { type Device as Things, toSend } from "bruh/merge"
import { browser, vapidKeys } from "./webpush.mts"
import { LINGER } from "../../src/social/event.mts"
import { lists } from "../shared/held.mts"

// The Worker's clock, pinned: a pin's day is counted on Durham's, and codes expire by it
const NOW = Date.parse("2026-10-07T16:00:00Z")
vi.useFakeTimers({ toFake: ["Date"] })
vi.setSystemTime(NOW)

const PAGE = `<html><head><title>A pin · notunh</title><meta property="og:title" content="A pin"><meta property="og:description" content="Somewhere, sometime"><meta property="og:url" content="https://notunh.app/p/"><meta name="twitter:title" content="A pin"></head><body></body></html>`

/** A Worker with a fresh database, the pin page as its asset, and a mailer that keeps what it's sent */
const worker = (vars: Partial<Env> = {}) => {
  const sent: Message[] = []
  const env = {
    DB: d1(),
    ASSETS: { fetch: async (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input).pathname === "/p/" ? new Response(PAGE, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 }) },
    EMAIL: { send: async ({ to, subject, text }: Message) => (sent.push({ to, subject, text }), { messageId: `test-${sent.length}` }) },
    ...vars
  } as unknown as Env
  /** A procedure called as bruh/rpc's proxy calls it, with any headers, its trailing undefined arguments left out */
  const called = (headers: Record<string, string>, name: keyof typeof api, ...given: unknown[]) => {
    const args = given.slice(0, given.findLastIndex(arg => arg !== undefined) + 1)
    return app.fetch(new Request(`http://notunh.app/api/${name}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(args) }), env)
  }
  /** A device: an id and a secret, calling the Worker as itself */
  const device = (name: string) => {
    const id = name.padEnd(16, "_")
    const secret = `secret-of-${id}`
    const call = (procedure: keyof typeof api, ...args: unknown[]) =>
      called({ authorization: `Bearer ${id}.${secret}` }, procedure, ...args)
    return { id, secret, call }
  }
  /** A procedure called as no device */
  const nobody = (procedure: keyof typeof api, ...args: unknown[]) =>
    called({}, procedure, ...args)
  const anyone = (path: string) => app.fetch(new Request(`http://notunh.app${path}`), env)
  return { env, sent, device, called, nobody, anyone }
}

type Device = ReturnType<ReturnType<typeof worker>["device"]>

/** What a procedure answered: the words of a refusal a person can expect, which is its value, or else the status */
const said = async (answer: Response | Promise<Response>) => {
  const response = await answer
  const refusal: unknown = response.status === 200 ? Object(await response.clone().json()).refused : undefined
  return typeof refusal === "string" ? refusal : response.status
}

/** A code's email as its reader takes it: the six digits, and the link's token */
const mailed = ({ subject, text }: Message) =>
  ({ code: subject.slice(0, 6), token: text.match(/:([0-9a-f]{32})$/m)![1] })

/** Every row of a table, as the Worker left it */
const rowsOf = (env: Env, table: string) =>
  (env.DB as unknown as ReturnType<typeof d1>).sqlite.prepare(`select * from ${table}`).all()

const soon = () => NOW + 3_600_000

/** Times an hour long, an hour apart from an hour from now */
const timesOf = (count: number): Time[] =>
  Array.from({ length: count }, (_, i) => ({ start: soon() + 2 * i * 3_600_000, end: soon() + (2 * i + 1) * 3_600_000 }))

const newPin = (overrides: Record<string, unknown> = {}) => ({
  id: `pin-${Math.random().toString(36).slice(2).padEnd(16, "0")}`,
  title: "Tennis", description: "Bring a racket", place: "Field House", where: "the courts",
  times: timesOf(1), visibility: "link",
  ...overrides
})

const made = async (device: Device, overrides: Record<string, unknown> = {}) => {
  const response = await device.call("makePin", newPin(overrides))
  expect(response.status, await response.clone().text()).toBe(200)
  return await response.json() as Pin
}

test("a pin is made once under its id, read by anyone without who made it, and read as the maker's by its maker", async () => {
  const { device, nobody } = worker()
  const ana = device("ana")
  const body = newPin()
  const pin = await made(ana, body)
  expect(pin).toMatchObject({ id: body.id, title: "Tennis", place: "Field House", source: "pin", url: `https://notunh.app/p/${body.id}`, going: 0, yours: true, isGoing: false })
  // Again, as a retry, is the same pin, not another
  expect((await ana.call("makePin", body)).status).toBe(200)
  const read = await (await nobody("pin", body.id)).json() as Pin
  expect(read).not.toHaveProperty("yours")
  expect(JSON.stringify(read)).not.toContain("ana")
  // Another device can't take the id
  expect((await device("bo").call("makePin", body)).status).toBe(409)
})

test("a secret set by a device's first command is the one every later command needs", async () => {
  const { device, called, nobody } = worker()
  const ana = device("ana")
  await made(ana)
  expect((await called({ authorization: `Bearer ${ana.id}.not-the-secret-at-all` }, "makePin", newPin())).status).toBe(401)
  expect((await called({ authorization: `Bearer ${ana.secret}` }, "makePin", newPin())).status).toBe(401)
  expect((await nobody("makePin", newPin())).status).toBe(401)
})

test("a procedure is called by POST with a JSON array of its arguments from this site, and no other is", async () => {
  const { env, device } = worker()
  const ana = device("ana")
  const json = { "content-type": "application/json" }
  expect((await app.fetch(new Request("http://notunh.app/api/nothing", { method: "POST", headers: json, body: "[]" }), env)).status).toBe(404)
  expect((await app.fetch(new Request("http://notunh.app/api/me", { method: "POST", headers: json, body: JSON.stringify({}) }), env)).status).toBe(400)
  expect((await app.fetch(new Request("http://notunh.app/api/me", { method: "POST", headers: { ...json, "sec-fetch-site": "cross-site" }, body: "[]" }), env)).status).toBe(403)
  // What a form on another site's page can post without a preflight isn't taken
  expect((await app.fetch(new Request("http://notunh.app/api/me", { method: "POST", body: "[]" }), env)).status).toBe(415)
  const refused = await ana.call("makePin", newPin({ title: "" }))
  expect(refused.status).toBe(400)
  expect(await refused.text()).toMatch(/^title: /)
})

test("what's checked: text lengths, the window, a place, one to three times, spots, and the daily count", async () => {
  const { device } = worker()
  const ana = device("ana")
  const refused = async (overrides: Record<string, unknown>, answer: number | string) =>
    expect(await said(ana.call("makePin", newPin(overrides))), JSON.stringify(overrides)).toBe(answer)
  await refused({ title: "" }, 400)
  await refused({ title: "x".repeat(81) }, 400)
  await refused({ description: "x".repeat(501) }, 400)
  await refused({ times: [{ start: soon(), end: soon() - 1 }] }, 400)
  await refused({ times: [{ start: NOW - 2 * 86_400_000, end: NOW }] }, "An event is for the coming weeks")
  await refused({ times: [] }, 400)
  await refused({ times: timesOf(4) }, 400)
  await refused({ place: undefined }, 400)
  await refused({ spots: 0 }, 400)
  await refused({ spots: 1.5 }, 400)
  await refused({ visibility: "public" }, "Listing an event takes a verified UNH address")
  await refused({ times: timesOf(3), spots: 4 }, 200)
  for (let i = 1; i < MAX_PINS_A_DAY; i++)
    await made(ana)
  // Refused in its words, as a 429 would be taken for too much at once and shown as a failure (PIN-11)
  await refused({}, 403)
})

test("going is a count anyone sees and a toggle each device has, and the host alone deletes", async () => {
  const { device, nobody } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana)
  const go = async (who: Device, going: boolean) => (await (await who.call("setGoing", pin.id, going)).json()) as Pin
  expect(await go(bo, true)).toMatchObject({ going: 1, isGoing: true, yours: false })
  expect(await go(bo, true)).toMatchObject({ going: 1 })
  expect(await go(cy, true)).toMatchObject({ going: 2, isGoing: true })
  expect(await go(bo, false)).toMatchObject({ going: 1, isGoing: false })
  expect((await (await nobody("pin", pin.id)).json() as Pin).going).toBe(1)
  expect(await said(bo.call("deletePin", pin.id))).toBe("Not your event")
  expect((await ana.call("deletePin", pin.id)).status).toBe(204)
  expect((await nobody("pin", pin.id)).status).toBe(204)
  expect(await said(cy.call("setGoing", pin.id, true))).toBe("No such event")
})

test("spots fill: Going reads as taken of the spots, the one after the last is refused as Full, and leaving frees one", async () => {
  const { device } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana, { spots: 2 })
  const go = (who: Device, going: boolean) => who.call("setGoing", pin.id, going)
  expect(await (await go(ana, true)).json()).toMatchObject({ going: 1, spots: 2 })
  expect(await (await go(bo, true)).json()).toMatchObject({ going: 2, isGoing: true })
  expect(await said(go(cy, true))).toBe("Full")
  // Going again while going isn't another spot
  expect(await (await go(bo, true)).json()).toMatchObject({ going: 2 })
  await go(ana, false)
  expect(await (await go(cy, true)).json()).toMatchObject({ going: 2, isGoing: true })
})

/** An event of a few times to pick, made by its host, and a few others */
const picking = async (count: number, others: number, vars: Partial<Env> = {}) => {
  const made_ = worker(vars)
  const host = made_.device("host")
  const people = Array.from({ length: others }, (_, i) => made_.device(`person${i}`))
  const times = timesOf(count)
  const pin = await made(host, { times: [...times].reverse() })
  return { ...made_, host, people, pin, times }
}

const mark = async (who: Device, pin: Pin, time: number, marked: boolean, subscription?: unknown) =>
  who.call("mark", pin.id, time, marked, subscription)

const setTime = (who: Device, pin: Pin, time: number) =>
  who.call("setTime", pin.id, time)

test("an event of times to pick keeps them earliest first, spans them, takes marks until the host sets one, which makes it ordinary", async () => {
  const { host, people: [bo], pin, times } = await picking(3, 1)
  expect(pin).toMatchObject({ times, marks: [0, 0, 0], start: times[0].start, end: times[2].end, going: 0, marked: [] })
  expect(pin).not.toHaveProperty("chosen")
  expect(await (await mark(bo, pin, 2, true)).json()).toMatchObject({ marks: [0, 0, 1], marked: [2] })
  expect(await said(mark(bo, pin, 3, true))).toBe("No such time")
  const set = await (await setTime(host, pin, 2)).json() as Pin
  expect(set).toMatchObject({ chosen: 2, start: times[2].start, end: times[2].end, marks: [0, 0, 1], going: 0 })
  expect(await said(mark(bo, pin, 1, true))).toBe("The time's set")
  expect(await said(setTime(host, pin, 1))).toBe("The time's set")
  expect(await (await bo.call("setGoing", pin.id, true)).json()).toMatchObject({ going: 1, isGoing: true })
})

test("a device's asks are the pins whose times it marked, soonest first, until each has its time set or is unmarked", async () => {
  const { host, people: [bo, cy], pin, device, nobody } = await picking(3, 2)
  const later = await made(host, { times: timesOf(3).map(({ start, end }) => ({ start: start + 86_400_000, end: end + 86_400_000 })) })
  const asks = async (who: Device) => (await (await who.call("asks")).json() as Pin[]).map(({ id, marked }) => ({ id, marked }))
  expect(await asks(bo)).toEqual([])
  await mark(bo, later, 0, true)
  await mark(bo, pin, 2, true)
  await mark(bo, pin, 1, true)
  await mark(cy, later, 1, true)
  expect(await asks(bo)).toEqual([{ id: pin.id, marked: [1, 2] }, { id: later.id, marked: [0] }])
  expect(await asks(cy)).toEqual([{ id: later.id, marked: [1] }])
  // Set, it's an ordinary event, and unmarked, it's no ask
  await setTime(host, pin, 2)
  await mark(bo, later, 0, false)
  expect(await asks(bo)).toEqual([])
  expect(await asks(device("nobody"))).toEqual([])
  expect(await (await nobody("asks")).json()).toEqual([])
})

/** What a device does to an event while its time is to pick: marks or unmarks a time, or tries to go */
const Step = fc.record({ who: fc.nat(3), kind: fc.constantFrom("mark", "unmark", "go"), time: fc.nat(2) })

test("marks are idempotent per device: each time's count is the devices whose last word on it was a mark", () =>
  fc.assert(fc.asyncProperty(fc.array(Step, { maxLength: 25 }), async steps => {
    const { people, pin } = await picking(3, 4)
    const last = new Map<string, boolean>()
    let read = pin
    for (const { who, kind, time } of steps.filter(step => step.kind !== "go")) {
      read = await (await mark(people[who], pin, time, kind === "mark")).json() as Pin
      last.set(`${who} ${time}`, kind === "mark")
      expect(read.marked).toEqual([0, 1, 2].filter(t => last.get(`${who} ${t}`)))
    }
    expect(read.marks).toEqual([0, 1, 2].map(time => [0, 1, 2, 3].filter(who => last.get(`${who} ${time}`)).length))
  }), { numRuns: 30 })
)

test("nobody is going before the host sets a time, whatever anyone taps, and Set enrolls nobody", () =>
  fc.assert(fc.asyncProperty(fc.array(Step, { maxLength: 15 }), fc.nat(2), async (steps, chosen) => {
    const { host, people, pin, nobody } = await picking(3, 4)
    for (const { who, kind, time } of steps) {
      const answer = kind === "go" ? await people[who].call("setGoing", pin.id, true) : await mark(people[who], pin, time, kind === "mark")
      expect(await said(answer)).toBe(kind === "go" ? "The time's still to pick" : 200)
    }
    expect(await said(host.call("setGoing", pin.id, true))).toBe("The time's still to pick")
    expect((await (await nobody("pin", pin.id)).json() as Pin).going).toBe(0)
    expect(await (await setTime(host, pin, chosen)).json()).toMatchObject({ chosen, going: 0 })
    for (const person of people)
      expect(await (await person.call("pin", pin.id)).json()).toMatchObject({ isGoing: false })
  }), { numRuns: 30 })
)

test("only the host sets the time, once, from any of the host's devices", () =>
  fc.assert(fc.asyncProperty(fc.array(fc.nat(3), { maxLength: 6 }), fc.nat(2), async (tries, chosen) => {
    const { host, people, pin } = await picking(3, 4)
    for (const who of tries)
      expect(await said(setTime(people[who], pin, chosen))).toBe("Not your event")
    expect(await (await setTime(host, pin, chosen)).json()).toMatchObject({ chosen, yours: true })
    expect(await said(setTime(host, pin, (chosen + 1) % 3))).toBe("The time's set")
  }), { numRuns: 20 })
)

//#region Editing

/** What a pin's host edits: what it was made with, its times as the form shows them, and anything changed */
const editOf = (pin: Pin, changes: Record<string, unknown> = {}) => ({
  title: pin.title, description: pin.description, place: pin.place, where: pin.where, spots: pin.spots, visibility: pin.visibility,
  times: timesToEdit(pin),
  ...changes
})

const edit = (who: Device, pin: Pin, changes: Record<string, unknown> = {}) =>
  who.call("editPin", pin.id, editOf(pin, changes))

const edited = async (who: Device, pin: Pin, changes: Record<string, unknown> = {}) => {
  const response = await edit(who, pin, changes)
  expect(response.status, await response.clone().text()).toBe(200)
  return await response.json() as Pin
}

/** What a host may change an event to: text, a place, one to three times within the coming weeks, spots or none */
const anEdit = fc.record({
  title: fc.string({ minLength: 1, maxLength: 80 }).filter(text => text.trim() !== ""),
  description: fc.string({ maxLength: 500 }),
  place: fc.string({ minLength: 1, maxLength: 80 }).filter(text => text.trim() !== ""),
  where: fc.string({ maxLength: 80 }),
  spots: fc.option(fc.integer({ min: 1, max: 99 }), { nil: undefined }),
  times: fc.array(fc.tuple(fc.integer({ min: 0, max: 24 * 28 }), fc.integer({ min: 1, max: 6 })), { minLength: 1, maxLength: 3 })
    .map(times => times.map(([hours, long]) => ({ start: soon() + hours * 3_600_000, end: soon() + (hours + long) * 3_600_000 })))
})

test("only the host edits an event, from any of the host's devices, and what's edited is what anyone reads back", () =>
  fc.assert(fc.asyncProperty(anEdit, fc.nat(1), async (changes, by) => {
    const { device, nobody } = worker()
    const [phone, laptop, bo] = [device("phone"), device("laptop"), device("bo")]
    const pin = await made(phone, { times: timesOf(2), spots: 5 })
    const { code } = await (await laptop.call("linkCode")).json() as { code: string }
    await phone.call("approve", code)
    expect(await said(edit(bo, pin, changes))).toBe("Not your event")
    const host = [phone, laptop][by]
    const saved = await edited(host, pin, changes)
    const read = await (await nobody("pin", pin.id)).json() as Pin
    expect({ ...saved, yours: undefined, isGoing: undefined, marked: undefined }).toEqual({ ...read, yours: undefined, isGoing: undefined, marked: undefined })
    expect(saved.yours).toBe(true)
    const times = sortedTimes(changes.times)
    expect(read).toMatchObject({
      title: changes.title.trim(), description: changes.description.trim(), place: changes.place.trim(), where: changes.where.trim(),
      times: times.length > 1 ? times : [], ...spanOf(times)
    })
    expect(read.spots).toBe(changes.spots)
  }), { numRuns: 25 })
)

test("an edit's times are checked as a pin's are where they're new, so one under way for a day is still its host's to word", async () => {
  const { device } = worker()
  const ana = device("ana")
  // Three days long, so under way two days on, as one long over is gone (PIN-18)
  const pin = await made(ana, { times: [{ start: soon(), end: soon() + 3 * 86_400_000 }] })
  vi.setSystemTime(NOW + 2 * 86_400_000)
  try {
    expect(await edited(ana, pin, { title: "Tennis, still" })).toMatchObject({ title: "Tennis, still", start: pin.start })
    expect(await said(edit(ana, pin, { times: [{ start: pin.start - 3_600_000, end: pin.end }] }))).toBe("An event is for the coming weeks")
  }
  finally {
    vi.setSystemTime(NOW)
  }
})

test("an edit is checked as a pin is made, listing it takes a verified address, and a pin gone or hidden isn't edited", async () => {
  const { device, sent } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana)
  const refused = async (changes: Record<string, unknown>, answer: number | string) =>
    expect(await said(edit(ana, pin, changes)), JSON.stringify(changes)).toBe(answer)
  await refused({ title: "" }, 400)
  await refused({ title: "x".repeat(81) }, 400)
  await refused({ description: "x".repeat(501) }, 400)
  await refused({ times: [{ start: soon(), end: soon() - 1 }] }, 400)
  await refused({ times: [{ start: NOW - 2 * 86_400_000, end: NOW }] }, "An event is for the coming weeks")
  await refused({ times: [] }, 400)
  await refused({ times: timesOf(4) }, 400)
  await refused({ place: undefined }, 400)
  await refused({ spots: 0 }, 400)
  await refused({ visibility: "public" }, "Listing an event takes a verified UNH address")
  await ana.call("sendCode", "ana@unh.edu")
  await ana.call("verify", "ana@unh.edu", sent[0].subject.slice(0, 6))
  expect(await edited(ana, pin, { visibility: "public" })).toMatchObject({ visibility: "public" })
  // Edits aren't pins made, so they're not counted as those are
  for (let i = 0; i < MAX_PINS_A_DAY; i++)
    await edited(ana, pin, { title: `Tennis ${i}` })
  await bo.call("report", pin.id)
  await cy.call("report", pin.id)
  expect(await said(edit(ana, pin))).toBe("No such event")
  expect(await said(ana.call("editPin", "no-such-pin-at-all", editOf(pin)))).toBe("No such event")
})

test("spots never drop below those going, and an edit refused for it changes nothing", async () => {
  const { device } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana, { spots: 4 })
  for (const who of [bo, cy])
    await who.call("setGoing", pin.id, true)
  expect(await said(edit(ana, pin, { spots: 1, title: "Squash" }))).toBe("2 are going; spots can't be fewer")
  expect(await (await ana.call("pin", pin.id)).json()).toMatchObject({ title: "Tennis", spots: 4, going: 2 })
  expect(await edited(ana, pin, { spots: 2 })).toMatchObject({ spots: 2, going: 2 })
  expect(await said(device("dee").call("setGoing", pin.id, true))).toBe("Full")
  const unlimited = await edited(ana, pin, { spots: undefined })
  expect(unlimited).not.toHaveProperty("spots")
  // Moved to another time, those going still are
  expect(await edited(ana, pin, { times: [{ start: soon() + 86_400_000, end: soon() + 90_000_000 }] })).toMatchObject({ going: 2, start: soon() + 86_400_000 })
})

test("times edited keep each mark on its time where that's kept and drop the rest, and are to pick from again", () =>
  fc.assert(fc.asyncProperty(
    fc.array(fc.subarray([0, 1, 2]), { minLength: 3, maxLength: 3 }), fc.subarray([0, 1, 2]), fc.integer({ min: 0, max: 3 }),
    async (marked, keep, adding) => {
      const { host, people, pin, times } = await picking(3, 3)
      for (const [who, marks] of marked.entries())
        for (const time of marks)
          await mark(people[who], pin, time, true)
      // New times, each half an hour off the hour, so none is one of those offered before
      const added = Array.from({ length: Math.min(adding, 3 - keep.length) }, (_, i) => ({ start: soon() - 1_800_000 + 4 * i * 3_600_000, end: soon() + 4 * i * 3_600_000 }))
      const given = [...keep.map(i => times[i]), ...added]
      fc.pre(given.length > 1 && !(keep.length === 3 && added.length === 0))
      const saved = await edited(host, pin, { times: given })
      const now = sortedTimes(given)
      const indexOf = (time: Time) => now.findIndex(({ start, end }) => start === time.start && end === time.end)
      expect(saved.times).toEqual(now)
      expect(saved).not.toHaveProperty("chosen")
      expect(saved.marks).toEqual(now.map(time => {
        const was = times.findIndex(({ start }) => start === time.start)
        return was < 0 || !keep.includes(was) ? 0 : marked.filter(marks => marks.includes(was)).length
      }))
      for (const [who, marks] of marked.entries())
        expect((await (await people[who].call("pin", pin.id)).json() as Pin).marked)
          .toEqual(marks.filter(i => keep.includes(i)).map(i => indexOf(times[i])).sort((a, b) => a - b))
    }
  ), { numRuns: 30 })
)

test("a set time edited away clears it, one time makes an ordinary event keeping who's going, and times as they were change nothing", async () => {
  const { host, people: [bo, cy], pin, times } = await picking(3, 2)
  await mark(bo, pin, 1, true)
  const set = await (await setTime(host, pin, 1)).json() as Pin
  await bo.call("setGoing", pin.id, true)
  // Times as the host sees them, the one set, change nothing but what's said
  expect(await edited(host, set, { title: "Chess" })).toMatchObject({ title: "Chess", chosen: 1, times, marks: [0, 1, 0], going: 1 })
  // Another one time, which makes it an ordinary event at that time, with who's going still going
  const moved = await edited(host, pin, { times: [times[2]] })
  expect(moved).toMatchObject({ times: [], marks: [], ...times[2], going: 1 })
  expect(moved).not.toHaveProperty("chosen")
  // Several again are to pick from, so nobody's going, and Going waits for the host to set one
  const reopened = await edited(host, moved, { times: [times[0], times[2]] })
  expect(reopened).toMatchObject({ times: [times[0], times[2]], marks: [0, 0], going: 0 })
  expect(await said(cy.call("setGoing", pin.id, true))).toBe("The time's still to pick")
  expect(await (await mark(cy, pin, 1, true)).json()).toMatchObject({ marks: [0, 1] })
})

//#endregion

afterEach(() => {
  vi.unstubAllGlobals()
})

const [vapid, phone] = await Promise.all([vapidKeys(), browser()])

/** A device's push subscription, at an address of its own */
const subscriptionOf = (who: Device) =>
  ({ endpoint: `https://fcm.googleapis.com/fcm/send/${who.id}`, keys: phone.keys })

/** Every push sent, by the address it went to, read as the phone reads it */
const pushes = () => {
  const sent: { to: string, body: Promise<string> }[] = []
  vi.stubGlobal("fetch", async (request: Request) => {
    sent.push({ to: new URL(request.url).pathname.split("/").at(-1)!, body: request.arrayBuffer().then(body => phone.decrypt(new Uint8Array(body))) })
    return new Response(null, { status: 201 })
  })
  return sent
}

test("setting a time asks whoever marked it, with a subscription, \"Going?\", and nobody else anything", () =>
  fc.assert(fc.asyncProperty(fc.array(fc.subarray([0, 1, 2]), { minLength: 4, maxLength: 4 }), fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), fc.nat(2), async (marked, subscribed, chosen) => {
    const sent = pushes()
    const { host, people, pin } = await picking(3, 4, { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey } as Partial<Env>)
    for (const [who, times] of marked.entries())
      for (const time of times)
        expect((await mark(people[who], pin, time, true, subscribed[who] ? subscriptionOf(people[who]) : undefined)).status).toBe(200)
    // The host marking nothing, and nobody pushed before the time is set
    expect(sent).toHaveLength(0)
    const set = await (await setTime(host, pin, chosen)).json() as Pin
    const asked = people.filter((_, who) => marked[who].includes(chosen) && subscribed[who]).map(who => who.id)
    expect(sent.map(({ to }) => to).sort()).toEqual(asked.sort())
    for (const { body } of sent)
      expect(JSON.parse(await body) as Ask).toEqual(askOf(set))
  }), { numRuns: 25 })
)

test("a subscription its push service says is gone isn't pushed to again", async () => {
  const vars = { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey } as Partial<Env>
  const { env, host, people: [bo], pin } = await picking(2, 1, vars)
  let tries = 0
  vi.stubGlobal("fetch", async () => (tries++, new Response(null, { status: 410 })))
  await mark(bo, pin, 0, true, subscriptionOf(bo))
  await setTime(host, pin, 0)
  expect(tries).toBe(1)
  const { push } = (env.DB as unknown as ReturnType<typeof d1>).sqlite.prepare("select push from devices where id = ?").get(bo.id) as { push: string | null }
  expect(push).toBeNull()
})

test("reports from two devices hide a pin from everyone, from one device twice don't", async () => {
  const { device, nobody, anyone } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana)
  const report = async (who: Device) => (await (await who.call("report", pin.id)).json()) as { hidden: boolean }
  expect(await report(bo)).toEqual({ hidden: false })
  expect(await report(bo)).toEqual({ hidden: false })
  expect((await nobody("pin", pin.id)).status).toBe(200)
  expect(await report(cy)).toEqual({ hidden: HIDE <= 2 })
  expect((await nobody("pin", pin.id)).status).toBe(204)
  expect((await anyone(`/p/${pin.id}`)).status).toBe(404)
})

test("a code links the device that shows it to the person of the device that approves it, pins and all, within its time", async () => {
  const { device, nobody } = worker()
  const [phone, laptop, other] = [device("phone"), device("laptop"), device("other")]
  const pin = await made(laptop, { times: timesOf(2) })
  const { code, expires } = await (await laptop.call("linkCode")).json() as { code: string, expires: number }
  expect(parseCode(code)).toBe(code)
  expect(expires).toBeGreaterThan(NOW)
  expect(await (await laptop.call("linked", code)).json()).toMatchObject({ linked: false })
  // Only the device that made the code may ask after it
  expect((await phone.call("linked", code)).status).toBe(204)
  expect((await nobody("linked", code)).status).toBe(401)
  // Approving your own code links nothing, and says to approve it on the other device
  expect(await said(laptop.call("approve", shown(code)))).toBe("That's this device's own code; approve it on your other device")
  expect((await phone.call("approve", code.toLowerCase())).status).toBe(200)
  expect(await (await laptop.call("linked", code)).json()).toMatchObject({ linked: true })
  // One person now: the laptop's pin is the phone's to set and delete, and the code is spent
  expect((await phone.call("setTime", pin.id, 1)).status).toBe(200)
  const me = await Promise.all([phone, laptop].map(async who => (await (await who.call("me")).json() as { person: string }).person))
  expect(me[0]).toBe(me[1])
  // Approved again, it's said to be linked already; anywhere else, used
  expect(await said(phone.call("approve", code))).toBe("Already linked; that device has your things")
  expect(await said(other.call("approve", code))).toBe("That code was already used")
  expect(await said(other.call("approve", "ABCD-EFGH"))).toBe("No such code, or it's expired")
  expect((await other.call("approve", "NOPE-CODE")).status).toBe(400)
})

test("a link code lasts two minutes, after which approving it says to show a new one, and two devices already linked are said to be", async () => {
  const { device } = worker()
  const [phone, laptop, tablet] = [device("phone"), device("laptop"), device("tablet")]
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  vi.setSystemTime(NOW + LINK_TTL)
  expect(await said(phone.call("approve", code))).toBe("That code expired; show a new one")
  expect(await (await laptop.call("linked", code)).json()).toMatchObject({ linked: false })
  vi.setSystemTime(NOW)
  const { code: fresh } = await (await laptop.call("linkCode")).json() as { code: string }
  expect((await phone.call("approve", fresh)).status).toBe(200)
  // The tablet, linked to the phone, is the laptop's too, so the laptop's next code is already its
  const { code: tablets } = await (await tablet.call("linkCode")).json() as { code: string }
  expect((await phone.call("approve", tablets)).status).toBe(200)
  const { code: again } = await (await tablet.call("linkCode")).json() as { code: string }
  expect(await said(laptop.call("approve", again))).toBe("Already linked; that device has your things")
})

test("a six-digit code sent to a UNH address verifies the person who typed it back, and lets them list pins", async () => {
  const { device, sent, nobody, env } = worker()
  const ana = device("ana")
  expect((await ana.call("sendCode", "ana@gmail.com")).status).toBe(400)
  const answer = await (await ana.call("sendCode", " Ana.B@Wildcats.UNH.edu ")).json()
  expect(answer).toEqual({ sent: true, at: NOW, expires: NOW + CODE_TTL, again: NOW + RESEND_AFTER })
  expect(sent).toHaveLength(1)
  expect(sent[0].to).toBe("ana.b@wildcats.unh.edu")
  const { code, token } = mailed(sent[0])
  expect(sent[0].text).toContain(`#verify=${encodeURIComponent("ana.b@wildcats.unh.edu")}:${token}`)
  // Only hashes are kept
  const kept = JSON.stringify(rowsOf(env, "codes"))
  expect(kept).not.toContain(code)
  expect(kept).not.toContain(token)
  expect(await (await ana.call("verify", "ana.b@wildcats.unh.edu", code)).json()).toEqual({ verified: "ana.b@wildcats.unh.edu", already: false })
  expect(await (await ana.call("me")).json()).toMatchObject({ verified: "ana.b@wildcats.unh.edu" })
  const pin = await made(ana, { visibility: "public" })
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(pin.start)
  const listed = await (await nobody("pinsFrom", day)).json() as Pin[]
  expect(listed.map(({ id }) => id)).toEqual([pin.id])
  expect(listed[0]).not.toHaveProperty("yours")
  // Asked for from the day before, it's listed only once the days asked for reach its own
  const before = addDays(day, -1)
  expect(await (await nobody("pinsFrom", before, 1)).json()).toEqual([])
  expect((await (await nobody("pinsFrom", before, 2)).json() as Pin[]).map(({ id }) => id)).toEqual([pin.id])
  expect((await nobody("pinsFrom", day, 0)).status).toBe(400)
  expect((await nobody("pinsFrom", day, PINS_AHEAD + 1)).status).toBe(400)
})

test("[PIN-01] a link-only pin is listed to its host and to a device going, as each has it, and to nobody else", async () => {
  const { device, nobody } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana)
  await bo.call("setGoing", pin.id, true)
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(pin.start)
  const listedTo = async (answer: Response | Promise<Response>) =>
    (await (await answer).json() as Pin[]).filter(({ id }) => id === pin.id)
  expect(await listedTo(ana.call("pinsFrom", day))).toMatchObject([{ yours: true, isGoing: false, going: 1 }])
  expect(await listedTo(bo.call("pinsFrom", day))).toMatchObject([{ yours: false, isGoing: true, going: 1 }])
  expect(await listedTo(cy.call("pinsFrom", day))).toEqual([])
  expect(await listedTo(nobody("pinsFrom", day))).toEqual([])
})

test("[PIN-09] text that turns direction is kept without its controls", async () => {
  const { device } = worker()
  const pin = await made(device("ana"), { title: "Picnic \u202Eby the pond", where: "\u2067the far side\u2069" })
  expect([pin.title, pin.where]).toEqual(["Picnic by the pond", "the far side"])
})

test("each kill switch answers 503 for its feature and nothing else", async () => {
  const { device } = worker({ SOCIAL_OFF: "pins link" })
  const ana = device("ana")
  expect((await ana.call("makePin", newPin())).status).toBe(503)
  expect((await ana.call("linkCode")).status).toBe(503)
  expect((await ana.call("sendCode", "ana@unh.edu")).status).toBe(200)
})

//#region Codes emailed

/** The Worker's clock moved to some ms after NOW, for the rest of a test, which `afterEach` puts back */
const at = (ms: number) =>
  vi.setSystemTime(NOW + ms)

afterEach(() => {
  vi.setSystemTime(NOW)
})

/** What a verify answered: the address verified, and whether it already was, or the refusal, with any tries left */
const verified = async (answer: Response | Promise<Response>) => {
  const response = await answer
  const body = Object(await response.clone().json().catch(() => ({}))) as { verified?: string, already?: boolean, refused?: string, left?: number }
  return response.status !== 200 ? response.status : body.refused ? (body.left === undefined ? body.refused : `${body.refused}, ${body.left} left`) : `${body.already ? "already " : ""}${body.verified}`
}

test("a code asked for again still works once its email arrives late, within its own 15 minutes, and the others are spent once one verifies", async () => {
  const { device, sent } = worker()
  const ana = device("ana")
  await ana.call("sendCode", "ana@unh.edu")
  at(RESEND_AFTER)
  await ana.call("sendCode", "ana@unh.edu")
  at(2 * RESEND_AFTER)
  await ana.call("sendCode", "ana@unh.edu")
  const [late, , last] = sent.map(mailed)
  // The first, delayed, verifies; the rest of hers for that address are spent, and answer that she's verified
  expect(await verified(ana.call("verify", "ana@unh.edu", late.code))).toBe("ana@unh.edu")
  expect(await verified(ana.call("verify", "ana@unh.edu", last.code))).toBe("already ana@unh.edu")
  expect(await verified(ana.call("verifyLink", "ana@unh.edu", last.token))).toBe("already ana@unh.edu")
})

test("a code lasts 15 minutes from when it was sent, typed or by its link", async () => {
  const { device, sent } = worker()
  const [ana, bo] = [device("ana"), device("bo")]
  await ana.call("sendCode", "ana@unh.edu")
  await bo.call("sendCode", "bo@unh.edu")
  const [first, second] = sent.map(mailed)
  at(CODE_TTL - 1)
  expect(await verified(ana.call("verify", "ana@unh.edu", first.code))).toBe("ana@unh.edu")
  at(CODE_TTL)
  expect(await verified(bo.call("verify", "bo@unh.edu", second.code))).toBe("That code expired; send a new one")
  expect(await verified(bo.call("verifyLink", "bo@unh.edu", second.token))).toBe("That code expired; send a new one")
  // A new one works
  at(CODE_TTL + 1)
  await bo.call("sendCode", "bo@unh.edu")
  expect(await verified(bo.call("verify", "bo@unh.edu", mailed(sent.at(-1)!).code))).toBe("bo@unh.edu")
})

test("a code verifies only the address it was sent to, so a code for the address before a change says so", async () => {
  const { device, sent } = worker()
  const ana = device("ana")
  await ana.call("sendCode", "anna@unh.edu")
  await ana.call("sendCode", "ana@unh.edu")
  const [typo, right] = sent.map(mailed)
  expect(await verified(ana.call("verify", "ana@unh.edu", typo.code))).toBe("That code is for another address")
  expect(await verified(ana.call("verify", "anna@unh.edu", right.code))).toBe("That code is for another address")
  expect(await verified(ana.call("verifyLink", "anna@unh.edu", right.token))).toBe("No such link")
  // None of which counted as a guess
  expect(await verified(ana.call("verify", "ana@unh.edu", right.code))).toBe("ana@unh.edu")
  expect(await (await ana.call("me")).json()).toMatchObject({ verified: "ana@unh.edu" })
})

test("a code typed back works on any device of the person who asked, and two people asking for one address never get in each other's way, nor join", async () => {
  const { device, sent } = worker()
  const [phone, laptop, library] = [device("phone"), device("laptop"), device("library")]
  // The phone and laptop are one person; the library computer another
  const { code: shown } = await (await laptop.call("linkCode")).json() as { code: string }
  await phone.call("approve", shown)
  await phone.call("sendCode", "pat@unh.edu")
  await library.call("sendCode", "pat@unh.edu")
  const [fromPhone, fromLibrary] = sent.map(mailed)
  // The phone's code typed on the library computer isn't the library's, and costs only the library's own a guess
  expect(await verified(library.call("verify", "pat@unh.edu", fromPhone.code))).toBe(`Not the code, ${CODE_TRIES - 1} left`)
  // A device that asked for none is told so
  expect(await verified(device("stranger").call("verify", "pat@unh.edu", fromPhone.code))).toBe("No code sent from this device; send one")
  // Typed on the laptop, linked to the phone, it verifies them both
  expect(await verified(laptop.call("verify", "pat@unh.edu", fromPhone.code))).toBe("pat@unh.edu")
  expect(await (await phone.call("me")).json()).toMatchObject({ verified: "pat@unh.edu" })
  // The library's own code still works, and the address is its person's from then, but nothing else moves
  expect(await (await library.call("verify", "pat@unh.edu", fromLibrary.code)).json()).toEqual({ verified: "pat@unh.edu", already: false })
  expect(await (await library.call("me")).json()).toMatchObject({ person: library.id, verified: "pat@unh.edu" })
  expect(await (await phone.call("me")).json()).toMatchObject({ person: phone.id, verified: null })
})

/** The person a device is now */
const personOf = async (who: Device) =>
  (await (await who.call("me")).json() as { person: string }).person

test("a code's link verifies the device that asked for it, once", async () => {
  const { device, sent } = worker()
  const laptop = device("laptop")
  await laptop.call("sendCode", "pat@unh.edu")
  const [{ token }] = sent.map(mailed)
  expect(await (await laptop.call("verifyLink", "pat@unh.edu", token)).json()).toEqual({ verified: "pat@unh.edu", already: false })
  expect(await (await laptop.call("me")).json()).toMatchObject({ verified: "pat@unh.edu" })
  // Used, it's already verified where it was used
  expect(await verified(laptop.call("verifyLink", "pat@unh.edu", token))).toBe("already pat@unh.edu")
  expect(await verified(laptop.call("verifyLink", "pat@unh.edu", "0".repeat(32)))).toBe("No such link")
  expect((await laptop.call("verifyLink", "pat@unh.edu", "not-a-token")).status).toBe(400)
})

test("a code's link verifies a device linked to the one that asked for it", async () => {
  const { device, sent } = worker()
  const [laptop, phone] = [device("laptop"), device("phone")]
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  await phone.call("approve", code)
  await laptop.call("sendCode", "pat@unh.edu")
  const [{ token }] = sent.map(mailed)
  expect(await verified(phone.call("verifyLink", "pat@unh.edu", token))).toBe("pat@unh.edu")
  expect(await (await laptop.call("me")).json()).toMatchObject({ verified: "pat@unh.edu" })
  expect(await personOf(laptop)).toBe(await personOf(phone))
})

test("a code's link forwarded to another person's device is refused there, joins nothing, and still works where it was asked for", async () => {
  const { device, sent, env } = worker()
  const [sender, victim] = [device("sender"), device("victim")]
  // The sender verifies their own address, then asks for another link to it and forwards it
  await sender.call("sendCode", "pat@unh.edu")
  await sender.call("verify", "pat@unh.edu", mailed(sent[0]).code)
  at(RESEND_AFTER)
  await sender.call("sendCode", "pat@unh.edu")
  const { token } = mailed(sent[1])
  await send(victim, { "dining-hall": { value: "hoco", at: 1, by: "v" } })
  expect(await verified(victim.call("verifyLink", "pat@unh.edu", token))).toBe("This link was sent from another device; send a code from this one")
  expect(await personOf(victim)).toBe(victim.id)
  expect(await (await victim.call("me")).json()).toMatchObject({ verified: null })
  expect(await thingsOf(sender)).toEqual({})
  // Nothing of the link was used, so it's the sender's still
  expect(rowsOf(env, "codes").filter(({ spent }) => spent !== null)).toHaveLength(1)
  expect(await verified(sender.call("verifyLink", "pat@unh.edu", token))).toBe("pat@unh.edu")
})

test("a code's link opened elsewhere on a device verified for the address is said to be, and changes nothing", async () => {
  const { device, sent } = worker()
  const [laptop, library] = [device("laptop"), device("library")]
  await library.call("sendCode", "pat@unh.edu")
  await library.call("verify", "pat@unh.edu", mailed(sent[0]).code)
  await laptop.call("sendCode", "pat@unh.edu")
  const { token } = mailed(sent[1])
  expect(await verified(library.call("verifyLink", "pat@unh.edu", token))).toBe("already pat@unh.edu")
  expect(await personOf(library)).toBe(library.id)
  expect(await verified(laptop.call("verifyLink", "pat@unh.edu", token))).toBe("pat@unh.edu")
  expect(await personOf(laptop)).toBe(laptop.id)
})

test("a code's link used once is used, and past its 15 minutes is expired, wherever it's opened", async () => {
  const { device, sent } = worker()
  const [laptop, other] = [device("laptop"), device("other")]
  await laptop.call("sendCode", "pat@unh.edu")
  at(RESEND_AFTER)
  await laptop.call("sendCode", "pat@wildcats.unh.edu")
  const [used, late] = sent.map(mailed)
  expect(await verified(laptop.call("verifyLink", "pat@unh.edu", used.token))).toBe("pat@unh.edu")
  expect(await verified(other.call("verifyLink", "pat@unh.edu", used.token))).toBe("This link was sent from another device; send a code from this one")
  at(RESEND_AFTER + CODE_TTL)
  expect(await verified(laptop.call("verifyLink", "pat@wildcats.unh.edu", late.token))).toBe("That code expired; send a new one")
  expect(await verified(other.call("verifyLink", "pat@wildcats.unh.edu", late.token))).toBe("This link was sent from another device; send a code from this one")
})

test("five wrong guesses spend a code, each told how many are left, a mistype costs one, and the link still works", async () => {
  const { device, sent } = worker()
  const ana = device("ana")
  await ana.call("sendCode", "ana@unh.edu")
  const { code, token } = mailed(sent[0])
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0")
  expect(await verified(ana.call("verify", "ana@unh.edu", wrong))).toBe(`Not the code, ${CODE_TRIES - 1} left`)
  for (let left = CODE_TRIES - 2; left > 0; left--)
    expect(await verified(ana.call("verify", "ana@unh.edu", wrong))).toBe(`Not the code, ${left} left`)
  expect(await verified(ana.call("verify", "ana@unh.edu", wrong))).toBe("Too many tries; send a new code")
  expect(await verified(ana.call("verify", "ana@unh.edu", code))).toBe("Too many tries; send a new code")
  // A new code takes five of its own
  at(RESEND_AFTER)
  await ana.call("sendCode", "ana@unh.edu")
  expect(await verified(ana.call("verify", "ana@unh.edu", wrong))).toBe(`Not the code, ${CODE_TRIES - 1} left`)
  // The first's link can't be guessed, so it works however many guesses its six digits took
  expect(await verified(ana.call("verifyLink", "ana@unh.edu", token))).toBe("ana@unh.edu")
})

test.prop([fc.integer({ min: CODE_TRIES + 1, max: 2 * CODE_TRIES }), fc.integer({ min: 2, max: SENDS_AN_HOUR + 2 }), fc.scheduler()], { numRuns: 10 })(
  "guesses and sends at once, interleaved at every read and write of D1, still check a code at most five times, and send an address at most eight an hour and a device once",
  async (guesses, senders, s) => {
    const { env, device, sent } = worker()
    const ana = device("ana")
    await ana.call("sendCode", "ana@unh.edu")
    const { code } = mailed(sent[0])
    const wrong = Array.from({ length: guesses }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, "0"))
    const db = env.DB
    env.DB = scheduled(db, s)
    const answers = Promise.all([...wrong, code].map(guess => verified(ana.call("verify", "ana@unh.edu", guess))))
    const sending = Promise.all(Array.from({ length: senders }, (_, i) => [0, 1].map(() => device(`asker${i}`).call("sendCode", "bo@unh.edu"))).flat())
    const [said] = await s.waitFor(Promise.all([answers, sending]), async turn => {
      await new Promise(resolve => setTimeout(resolve, 1))
      return turn()
    })
    env.DB = db
    const checked = said.filter(answer => answer === "ana@unh.edu" || String(answer).startsWith("Not the code"))
    expect(checked.length).toBeLessThanOrEqual(CODE_TRIES)
    const bos = sent.filter(({ to }) => to === "bo@unh.edu")
    expect(bos.length).toBe(Math.min(senders, SENDS_AN_HOUR))
  }
)

test("a code is read as typed or pasted, with spaces or dashes, and anything else isn't one", async () => {
  const { device, sent } = worker()
  const [ana, bo] = [device("ana"), device("bo")]
  await ana.call("sendCode", "ana@unh.edu")
  await bo.call("sendCode", "bo@unh.edu")
  const [a, b] = sent.map(mailed)
  expect(await verified(ana.call("verify", "ana@unh.edu", ` ${a.code.slice(0, 3)} ${a.code.slice(3)} `))).toBe("ana@unh.edu")
  expect(await verified(bo.call("verify", "bo@unh.edu", "12345"))).toBe(400)
  expect(await verified(bo.call("verify", "bo@unh.edu", "12345a"))).toBe(400)
  expect(await verified(bo.call("verify", "bo@unh.edu", `${b.code.slice(0, 3)}-${b.code.slice(3)}`))).toBe("bo@unh.edu")
})

test("codes to an address are sent once every 30 seconds a device, and eight an hour, whoever asks, and one that couldn't be sent counts for neither", async () => {
  const { device, sent } = worker()
  const [ana, bo] = [device("ana"), device("bo")]
  expect((await ana.call("sendCode", "ana@unh.edu")).status).toBe(200)
  const again = await ana.call("sendCode", "ana@unh.edu")
  expect([again.status, await again.text()]).toEqual([429, "Just sent; try again in a few seconds"])
  // Another device isn't held up by it
  expect((await bo.call("sendCode", "ana@unh.edu")).status).toBe(200)
  for (let i = 1; i < SENDS_AN_HOUR / 2; i++) {
    at(i * RESEND_AFTER)
    expect((await ana.call("sendCode", "ana@unh.edu")).status).toBe(200)
    expect((await bo.call("sendCode", "ana@unh.edu")).status).toBe(200)
  }
  expect(sent).toHaveLength(SENDS_AN_HOUR)
  at(10 * 60_000)
  const full = await device("cy").call("sendCode", "ana@unh.edu")
  expect([full.status, await full.text()]).toEqual([403, "Too many codes sent to that address; try again in 50 min"])
  expect(sent).toHaveLength(SENDS_AN_HOUR)
  at(60 * 60_000 + 1)
  expect((await device("cy").call("sendCode", "ana@unh.edu")).status).toBe(200)
})

test("a code the email service couldn't send is no code, so asking again at once is fine", async () => {
  let refusing = true
  const { device, env } = worker({ EMAIL: { send: async () => { if (refusing) throw Object.assign(new Error("limit"), { code: "E_DAILY_LIMIT_EXCEEDED" }); return { messageId: "x" } } } as unknown as SendEmail })
  vi.spyOn(console, "error").mockImplementation(() => {})
  expect((await device("ana").call("sendCode", "ana@unh.edu")).status).toBe(502)
  expect(rowsOf(env, "codes")).toEqual([])
  refusing = false
  expect((await device("ana").call("sendCode", "ana@unh.edu")).status).toBe(200)
})

test("codes a day old are pruned nightly, the rest kept", async () => {
  const { device, env } = worker()
  await device("ana").call("sendCode", "ana@unh.edu")
  at(DAY - 60_000)
  await device("bo").call("sendCode", "bo@unh.edu")
  at(DAY + 1)
  await drizzle(env.DB).batch(pruneSocial(drizzle(env.DB), Date.now()) as never)
  expect(rowsOf(env, "codes").map(({ address }) => address)).toEqual(["bo@unh.edu"])
})

/**
 * A step a person, or two, might take: asking for a code, waiting, typing one back right or wrong, opening its link,
 * or approving another device's link code
 */
const step = fc.oneof(
  fc.record({ kind: fc.constant("send" as const), by: fc.nat(2), to: fc.nat(1) }),
  fc.record({ kind: fc.constant("wait" as const), ms: fc.constantFrom(1_000, RESEND_AFTER, 5 * 60_000, CODE_TTL) }),
  fc.record({ kind: fc.constant("type" as const), by: fc.nat(2), to: fc.nat(1), of: fc.nat(12), mistyped: fc.boolean() }),
  fc.record({ kind: fc.constant("open" as const), by: fc.nat(2), to: fc.nat(1), of: fc.nat(12) }),
  fc.record({ kind: fc.constant("link" as const), by: fc.nat(2), of: fc.nat(2) })
)

test.prop([fc.array(step, { maxLength: 40 })], { numRuns: 60 })("whatever's asked, resent, changed, guessed, opened, or linked, in any order, no code verifies an address it wasn't sent to, nothing verifies after its 15 minutes, a send verifies at most once, a code or its link only on its asker's person, no verification ever moves a device to another person, and the limits hold", async steps => {
  const { device, sent } = worker()
  // The phone and laptop are one person, and the library computer another, until one is linked to the other
  const devices = [device("phone"), device("laptop"), device("library")]
  const { code: shown } = await (await devices[1].call("linkCode")).json() as { code: string }
  await devices[0].call("approve", shown)
  const addresses = ["pat@unh.edu", "pat@wildcats.unh.edu"]
  const sends: { address: string, by: number, at: number, code: string, token: string, wrong: number, verified: number }[] = []
  const personOf = async (by: number) => (await (await devices[by].call("me")).json() as { person: string }).person
  // Who each device is, which only approving a link code changes
  const people = [devices[0].id, devices[0].id, devices[2].id]
  let now = 0
  for (const taken of steps) {
    at(now)
    if (taken.kind === "wait")
      now += taken.ms
    else if (taken.kind === "link") {
      const { code } = await (await devices[taken.of].call("linkCode")).json() as { code: string }
      const answer = await devices[taken.by].call("approve", code)
      const was = people[taken.of]
      if (taken.by !== taken.of && was !== people[taken.by])
        people.forEach((person, i) => people[i] = person === was ? people[taken.by] : person)
      expect(answer.status).toBe(200)
    }
    else if (taken.kind === "send") {
      const answer = await devices[taken.by].call("sendCode", addresses[taken.to])
      const mine = sends.filter(({ by, address }) => by === taken.by && address === addresses[taken.to])
      const lastHour = sends.filter(({ address, at }) => address === addresses[taken.to] && at > now - 3_600_000)
      const allowed = !mine.some(({ at }) => at > now - RESEND_AFTER) && lastHour.length < SENDS_AN_HOUR
      expect(answer.status).toBe(allowed ? 200 : 429)
      if (answer.status === 200)
        sends.push({ address: addresses[taken.to], by: taken.by, at: now, ...mailed(sent.at(-1)!), wrong: 0, verified: 0 })
    }
    else {
      const of = sends[taken.of % Math.max(sends.length, 1)] as typeof sends[number] | undefined
      const address = addresses[taken.to]
      const typed = taken.kind === "type"
      const given = !of ? (typed ? "000000" : "0".repeat(32)) : typed ? (taken.mistyped ? String((Number(of.code) + 1) % 1_000_000).padStart(6, "0") : of.code) : of.token
      const answer = await (await devices[taken.by].call(typed ? "verify" : "verifyLink", address, given)).json() as { verified?: string, already?: boolean, refused?: string }
      if (answer.verified && !answer.already) {
        expect(of).toBeDefined()
        // Never a mistyped code, nor one sent to another address, nor one past its time, nor one spent
        expect(typed && taken.mistyped).toBe(false)
        expect(of!.address).toBe(address)
        expect(now).toBeLessThan(of!.at + CODE_TTL)
        expect(of!.verified).toBe(0)
        if (typed)
          expect(of!.wrong).toBeLessThan(CODE_TRIES)
        of!.verified++
        expect(await personOf(taken.by)).toBe(await personOf(of!.by))
      }
      if (!typed && of && answer.refused === "This link was sent from another device; send a code from this one")
        expect(await personOf(taken.by)).not.toBe(await personOf(of.by))
      if (answer.verified && answer.already)
        expect(await (await devices[taken.by].call("me")).json()).toMatchObject({ verified: address })
      // A guess that's none of the guesser's person's codes counts against each of theirs still good
      if (typed) {
        const person = await personOf(taken.by)
        const theirs = []
        for (const each of sends)
          if (await personOf(each.by) === person)
            theirs.push(each)
        if (!theirs.some(({ code }) => code === given))
          for (const each of theirs)
            if (each.verified === 0 && each.at + CODE_TTL > now && each.wrong < CODE_TRIES)
              each.wrong++
      }
    }
    expect(await Promise.all(devices.map((_, by) => personOf(by)))).toEqual(people)
  }
})

//#endregion

//#region Your things, kept for you

type Stamped = { value: unknown, at: number, by: string, wrote?: number }

/** Entries sent as they are, stamps and all, by the `state` procedure as a device, which answers all its person's things as kept, or refuses */
const send = async (who: Device, entries: Record<string, Partial<Stamped>>) => {
  const answer = await who.call("state", entries)
  return answer.ok ? await answer.json() as Entries : answer.status
}

/** What the Worker keeps for a device's person */
const thingsOf = async (who: Device) =>
  await send(who, {}) as Entries

/** One exchange of a device's things with the Worker, as src/shell/sync.mts makes it */
const exchanged = async (who: Device, things: Things) => {
  const sent = toSend(things)
  return takenByVersion(things, sent, await send(who, sent) as Entries)
}

/**
 * A write to a key, by a browser, at a time, of the version its code writes, said as data says it
 * (src/shared/format.mts), or of none, bare or with a version of another kind, which says nothing of its format, or
 * cleared, as removing a permit writes null
 */
const write = fc.record({
  key: fc.constantFrom(...SYNCED), value: fc.integer(), at: fc.integer({ min: 1, max: 1000 }), by: fc.constantFrom("a", "b", "c"),
  version: fc.constantFrom(undefined, 1, 2, 3, 0, -1, 1.5, "2", null), shape: fc.constantFrom("said", "bare", "cleared")
}).map(({ value, version, shape, ...stamp }) => ({
  ...stamp,
  value: shape === "cleared" ? null : shape === "bare" ? [stamp.by, stamp.at, value] : { [stamp.by]: stamp.at, value, ...version !== undefined && { version } }
}))

/** Whether a write is newer than another, or than none: of a newer version, else as bruh/merge orders them */
const isNewer = (a: Stamped, b: Stamped | undefined) => {
  if (!b)
    return true
  const [va, vb] = [versionOf(a.value), versionOf(b.value)]
  return va > vb || (va === vb && (a.at > b.at || (a.at === b.at && a.by > b.by)))
}

/** The newest of some writes to each key, as every device and the Worker order them */
const newest = (writes: readonly ({ key: Key } & Stamped)[]) => {
  const out: Record<string, Stamped> = {}
  for (const { key, ...entry } of writes)
    if (isNewer(entry, out[key]))
      out[key] = { ...entry, wrote: entry.at }
  return out
}

test("the Worker keeps each key's newest write, whichever of a person's devices sent it and in whatever order and batches", async () =>
  fc.assert(fc.asyncProperty(fc.array(write, { maxLength: 24 }), fc.array(fc.nat(2), { maxLength: 24 }), fc.array(fc.nat(3), { minLength: 1, maxLength: 6 }), async (writes, senders, cuts) => {
    const { device } = worker()
    const devices = [device("phone"), device("laptop"), device("tablet")]
    // One person: the phone approves the others' codes
    for (const other of devices.slice(1)) {
      const { code } = await (await other.call("linkCode")).json() as { code: string }
      expect((await devices[0].call("approve", code)).status).toBe(200)
    }
    let at = 0
    for (let i = 0; at < writes.length; i++) {
      const batch = writes.slice(at, at += 1 + cuts[i % cuts.length])
      await send(devices[senders[i % Math.max(1, senders.length)] ?? 0], Object.fromEntries(batch.map(({ key, ...entry }) => [key, entry])))
    }
    // A batch names a key once, so a key written twice in one is its last there, as a device sends it
    const sent: typeof writes = []
    at = 0
    for (let i = 0; at < writes.length; i++)
      sent.push(...Object.values(Object.fromEntries(writes.slice(at, at += 1 + cuts[i % cuts.length]).map(found => [found.key, found]))))
    for (const asking of devices)
      expect(await thingsOf(asking)).toEqual(newest(sent))
  }), { numRuns: 25 }))

test("a write is never kept as later than the Worker's clock, only keys kept for you are taken, values are bounded, so a person's things are never more than a row a key, and an older write isn't kept", async () => {
  const { env, device } = worker()
  const ana = device("ana")
  const ahead = NOW + 86_400_000
  const entries = await send(ana, { "parking-permit": { value: "commuter", at: ahead, by: "a" } }) as Entries
  expect(entries["parking-permit"]).toEqual({ value: "commuter", at: NOW, by: "a", wrote: ahead })
  // What a page would never send is refused whole, and nothing of it kept
  for (const [key, entry] of [["map-trip", { value: 1, at: 1, by: "a" }], ["map-goals", { value: "x".repeat(MAX_BYTES), at: 1, by: "a" }], ["map-goals", { at: 1, by: "a" }], ["map-goals", { value: 1, at: 1, by: "x".repeat(65) }]] as const)
    expect(await send(ana, { [key]: entry, "dining-hall": { value: "hoco", at: 1, by: "a" } })).toBe(400)
  // A key every object has of its own accord names nothing, and nothing is made of it
  expect(Object.keys(await send(ana, { ["__proto__"]: { value: 1, at: 1, by: "a" } }) as Entries)).toEqual(["parking-permit"])
  expect((await ana.call("state")).status).toBe(400)
  // Every key at its largest is all a person can ever have kept
  await send(ana, Object.fromEntries(SYNCED.map(key => [key, { value: "x".repeat(MAX_BYTES - 2), at: ahead + 1, by: "a" }])))
  const db = (env.DB as unknown as ReturnType<typeof d1>).sqlite
  expect(db.prepare("select count(*) as rows, sum(length(value)) as bytes from state").get()).toEqual({ rows: SYNCED.length, bytes: SYNCED.length * MAX_BYTES })
  // An older write than what's kept isn't kept, by another device or by the same one arriving late
  await send(ana, { "parking-permit": { value: "resident", at: 1, by: "b" }, "dining-hall": { value: "old", at: 2, by: "a" } })
  expect(await thingsOf(ana)).toMatchObject({ "parking-permit": { value: "x".repeat(MAX_BYTES - 2) }, "dining-hall": { value: "x".repeat(MAX_BYTES - 2), at: NOW } })
  // Another person's things are theirs alone
  expect(await thingsOf(device("bo"))).toEqual({})
})

test("a value cleared is kept as null, ordered as any other write, and every linked device goes on syncing", async () => {
  const { device } = worker()
  const [phone, laptop] = [device("phone"), device("laptop")]
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  await phone.call("approve", code)
  const valuesOf = async (asking: Device, entries: Record<string, Partial<Stamped>> = {}) =>
    Object.fromEntries(Object.entries(await send(asking, entries) as Entries).map(([key, { value }]) => [key, value]))
  await valuesOf(phone, { "parking-permit": { value: "commuter", at: 10, by: "p" }, "class-standing": { value: "senior", at: 10, by: "p" } })
  // The laptop removes the permit and goes back to all windows, and the phone takes both as cleared
  expect(await valuesOf(laptop, { "parking-permit": { value: null, at: 20, by: "l" }, "class-standing": { value: null, at: 20, by: "l" } })).toEqual({ "parking-permit": null, "class-standing": null })
  expect(await valuesOf(phone)).toEqual({ "parking-permit": null, "class-standing": null })
  // An older write doesn't undo the clearing, and a later one, or another key's, is kept as ever
  expect(await valuesOf(phone, { "parking-permit": { value: "resident", at: 15, by: "p" }, "dining-hall": { value: "philbrook", at: 21, by: "p" } })).toEqual({ "parking-permit": null, "class-standing": null, "dining-hall": "philbrook" })
  expect(await valuesOf(laptop, { "parking-permit": { value: "resident", at: 30, by: "l" } })).toEqual({ "parking-permit": "resident", "class-standing": null, "dining-hall": "philbrook" })
  // A write of a version clears nothing of an older one's, and isn't cleared by one
  await valuesOf(phone, { "class-standing": { value: { version: 1, standing: "senior" }, at: 40, by: "p" } })
  expect((await valuesOf(laptop, { "class-standing": { value: null, at: 50, by: "l" } }))["class-standing"]).toEqual({ version: 1, standing: "senior" })
})

test("a linked device's retried list write keeps its original order against a removal read back from D1", async () => {
  const { device } = worker()
  const [phone, laptop] = [device("phone"), device("laptop")]
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  expect((await phone.call("approve", code)).status).toBe(200)
  const key = "courses-saved"
  const saved = written({ by: "phone", entries: {}, unsent: [] }, key, ["MATH 425"], NOW + 10_000)
  const sent = toSend(saved)
  expect((await phone.call("state", sent, NOW + 10_000)).status).toBe(200)
  const seen = await thingsOf(laptop)
  at(100)
  const remove = written({ by: "laptop", entries: seen, unsent: [] }, key, [], NOW + 100)
  expect((await laptop.call("state", toSend(remove), NOW + 100)).status).toBe(200)
  at(200)
  const retried = await phone.call("state", sent, NOW + 10_050)
  expect(retried.status).toBe(200)
  expect((await retried.json() as Entries)[key].value).toEqual([])
  expect((await thingsOf(laptop))[key].value).toEqual([])
})

test.prop([fc.integer({ min: 1, max: 3_600_000 }), fc.array(fc.record({ value: fc.integer(), isExchanged: fc.boolean(), isAnswerLost: fc.boolean() }), { minLength: 1, maxLength: 8 })], { numRuns: 30 })(
  "a phone whose clock runs ahead keeps the latest of its quick writes of one key, however they fall between exchanges all within one instant of the Worker's clock, and whichever answers are lost",
  async (ahead, writes) => {
    const { device } = worker()
    const phone = device("phone")
    let things: Things = { by: "p", entries: {}, unsent: [] }
    for (const { value, isExchanged, isAnswerLost } of writes) {
      things = written(things, "dining-diets", value, NOW + ahead)
      if (isExchanged) {
        const after = await exchanged(phone, things)
        if (!isAnswerLost)
          things = after
      }
    }
    things = await exchanged(phone, things)
    expect(things.unsent).toEqual([])
    expect(things.entries["dining-diets"].value).toBe(writes.at(-1)!.value)
    expect((await thingsOf(phone))["dining-diets"]).toEqual(things.entries["dining-diets"])
  }
)

test.prop([fc.integer({ min: 1, max: 3_600_000 }), fc.array(fc.integer(), { minLength: 2, maxLength: 4 }), fc.scheduler()], { numRuns: 30 })(
  "tabs of a phone whose clock runs ahead, each writing a key and asking at once with no lock between them, their requests interleaved at every read and write of D1 and their answers taken as they come, keep the phone's last write, on the Worker and the phone",
  async (ahead, values, s) => {
    const { env, device } = worker()
    const phone = device("phone")
    let things: Things = { by: "p", entries: {}, unsent: [] }
    const db = env.DB
    env.DB = scheduled(db, s)
    const asking = values.map(async value => {
      things = written(things, "dining-diets", value, NOW + ahead)
      const sent = toSend(things)
      const answer = await send(phone, sent) as Entries
      things = takenByVersion(things, sent, answer)
    })
    await s.waitFor(Promise.all(asking), async turn => {
      await new Promise(resolve => setTimeout(resolve, 1))
      return turn()
    })
    env.DB = db
    expect((await thingsOf(phone))["dining-diets"]?.value).toBe(values.at(-1))
    expect(things.entries["dining-diets"].value).toBe(values.at(-1))
    expect(things.unsent).toEqual([])
  }
)

for (const { key, list } of lists)
  test.prop([fc.array(fc.record({ by: fc.nat(2), item: fc.constantFrom("w", "x", "y", "z") }), { minLength: 1, maxLength: 6 }), fc.scheduler()], { numRuns: 20 })(
    `${key}: items linked devices each add from the list as they had it, sent at once and interleaved at every read and write of D1, are all kept, on the Worker and each device`,
    async (adds, s) => {
      const { env, device } = worker()
      const phones = [device("phone"), device("laptop"), device("tablet")]
      for (const other of phones.slice(1)) {
        const { code } = await (await other.call("linkCode")).json() as { code: string }
        expect((await phones[0].call("approve", code)).status).toBe(200)
      }
      // Each device's things, each from an empty list, and each item its own
      const things: Things[] = phones.map((_, i) => ({ by: `d${i}`, entries: {}, unsent: [] }))
      const db = env.DB
      env.DB = scheduled(db, s)
      const asking = adds.map(async ({ by, item }, i) => {
        const named = list.named(item + "abc"[by])
        things[by] = written(things[by], key, list.added(things[by].entries[key]?.value ?? null, named), NOW + i)
        const sent = toSend(things[by])
        things[by] = takenByVersion(things[by], sent, await send(phones[by], sent) as Entries)
        return named
      })
      const added = await s.waitFor(Promise.all(asking), async turn => {
        await new Promise(resolve => setTimeout(resolve, 1))
        return turn()
      })
      env.DB = db
      const kept = await thingsOf(phones[0])
      expect(list.items(kept[key].value).toSorted()).toEqual([...new Set(added)].toSorted())
      for (const [i, phone] of phones.entries()) {
        things[i] = await exchanged(phone, things[i])
        expect(things[i].entries[key]?.value ?? kept[key].value).toEqual(kept[key].value)
      }
    }
  )

test.prop([fc.array(write, { maxLength: 12 })], { numRuns: 30 })("an exchange asked again, as when its answer never came, is answered the same and changes nothing", async writes => {
  const { env, device } = worker()
  const phone = device("phone")
  const db = (env.DB as unknown as ReturnType<typeof d1>).sqlite
  for (const { key, ...entry } of writes) {
    const first = await send(phone, { [key]: entry })
    const rows = db.prepare("select * from state order by key").all()
    expect(await send(phone, { [key]: entry })).toEqual(first)
    expect(db.prepare("select * from state order by key").all()).toEqual(rows)
  }
})

/** A procedure called bearing only the cookie a response set, as a browser whose own storage was cleared calls it, over https */
const withCookie = (env: Env, setCookie: string | null, name: keyof typeof api, ...args: unknown[]) =>
  app.fetch(new Request(`https://notunh.app/api/${name}`, { method: "POST", headers: { "content-type": "application/json", ...setCookie && { cookie: setCookie.split(";")[0] } }, body: JSON.stringify(args) }), env)

test("a command sets the device's cookie, which alone gets its id and secret back and asks as it, and no other device's", async () => {
  const { env, device, called } = worker()
  const ana = device("ana")
  await send(ana, { "courses-saved": { value: ["202610:12496"], at: 5, by: "a" } })
  const answer = await ana.call("state", {})
  const setCookie = answer.headers.get("set-cookie")
  expect(setCookie).toContain("HttpOnly")
  // A read alone renews nothing
  expect((await ana.call("pinsFrom", "2026-10-07")).headers.get("set-cookie")).toBeNull()
  // Storage cleared: the cookie alone is the device again
  const session = await withCookie(env, setCookie, "session")
  expect(session.status).toBe(200)
  expect(await session.json()).toEqual({ device: ana.id, secret: ana.secret })
  expect(session.headers.get("set-cookie")).toContain("Secure")
  const state = await (await withCookie(env, setCookie, "state", {})).json() as Entries
  expect(state["courses-saved"]?.value).toEqual(["202610:12496"])
  // Not with no cookie, nor a secret that isn't the one set; a browser with none is answered nothing, as no error
  expect((await withCookie(env, null, "state", {})).status).toBe(401)
  for (const cookie of [null, `notunh-device=${ana.id}.${"x".repeat(32)}`]) {
    const none = await withCookie(env, cookie, "session")
    expect(none.status).toBe(204)
    expect(await none.text()).toBe("")
    expect(none.headers.get("set-cookie")).toBeNull()
  }
  // A bearer token is taken over the cookie, so a page that keeps its own id and secret is that device
  const bo = device("bo")
  const me = await called({ authorization: `Bearer ${bo.id}.${bo.secret}`, cookie: setCookie!.split(";")[0] }, "me")
  expect(await me.json()).toMatchObject({ person: bo.id })
})

test("linking keeps each key's newer write of the two people's, and verifying a UNH address another device verified joins nothing", async () => {
  const { device, sent } = worker()
  const [phone, laptop] = [device("phone"), device("laptop")]
  await send(phone, { "parking-permit": { value: "commuter", at: 10, by: "p" }, "dining-hall": { value: "philbrook", at: 30, by: "p" } })
  await send(laptop, { "parking-permit": { value: "resident", at: 20, by: "l" }, "dining-hall": { value: "holloway", at: 5, by: "l" }, "map-goals": { value: [], at: 1, by: "l" } })
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  await phone.call("approve", code)
  const linked = await thingsOf(laptop)
  expect(Object.fromEntries(Object.entries(linked).map(([key, { value }]) => [key, value]))).toEqual({ "parking-permit": "resident", "dining-hall": "philbrook", "map-goals": [] })
  expect(await thingsOf(phone)).toEqual(linked)

  // The phone verifies its address; a new device verifying it too takes the address, and nothing else of anyone's
  await phone.call("sendCode", "pat@unh.edu")
  await phone.call("verify", "pat@unh.edu", sent.at(-1)!.subject.slice(0, 6))
  const fresh = device("fresh-phone")
  await fresh.call("sendCode", "pat@unh.edu")
  const verifiedThere = await fresh.call("verify", "pat@unh.edu", sent.at(-1)!.subject.slice(0, 6))
  expect(await verifiedThere.json()).toEqual({ verified: "pat@unh.edu", already: false })
  expect(await thingsOf(fresh)).toEqual({})
  expect(await thingsOf(phone)).toEqual(linked)
  expect(await personOf(fresh)).toBe(fresh.id)
  expect(await personOf(phone)).toBe(await personOf(laptop))
})

const during = fc.record({ by: fc.nat(2), key: fc.constantFrom<Key>("dining-hall", "parking-permit", "map-goals"), value: fc.integer() })

test.prop([fc.array(during, { maxLength: 6 }), fc.scheduler()], { numRuns: 30 })("writes of either person's things while one is linked to the other, at once and interleaved at every read and write of D1, lose nothing: each write the Worker answered is kept, or a newer of its key, by the person linked to, whichever device asks, and no row is left with a person nobody is any more", async (writes, s) => {
  const { env, device } = worker()
  const [ana, ann, ben] = [device("ana"), device("ann"), device("ben")]
  // Ana and Ann are one person, Ben another, each with things of their own already
  const { code: paired } = await (await ann.call("linkCode")).json() as { code: string }
  expect((await ana.call("approve", paired)).status).toBe(200)
  const before: ({ key: Key } & Stamped)[] = [{ key: "dining-hall", value: "hoco", at: 1, by: ana.id }, { key: "parking-permit", value: "resident", at: 2, by: ben.id }]
  await send(ana, { [before[0].key]: before[0] })
  await send(ben, { [before[1].key]: before[1] })
  const { code } = await (await ana.call("linkCode")).json() as { code: string }
  // From here on, every read and write of D1 waits its turn
  const db = env.DB
  env.DB = scheduled(db, s)
  const taken: ({ key: Key } & Stamped)[] = [...before]
  const writers = [ana, ann, ben]
  const linking = ben.call("approve", code)
  const writing = writes.map(async ({ by, key, value }, i) => {
    const sent = { key, value, at: 10 + i, by: writers[by].id }
    if (typeof await send(writers[by], { [key]: sent }) === "object")
      taken.push(sent)
  })
  // Each turn given once every request has reached its next read or write, past the work between, as hashing secrets
  const [linked] = await s.waitFor(Promise.all([linking, ...writing]), async turn => {
    await new Promise(resolve => setTimeout(resolve, 1))
    return turn()
  })
  env.DB = db
  expect(linked.status, await linked.clone().text()).toBe(200)
  const things = await thingsOf(ben)
  for (const { key, ...stamp } of taken)
    expect(things[key] && !isNewer(stamp, things[key])).toBe(true)
  expect(await thingsOf(ana)).toEqual(things)
  expect(await thingsOf(ann)).toEqual(things)
  const people = await Promise.all([ana, ann, ben].map(async who => (await (await who.call("me")).json() as { person: string }).person))
  expect(new Set(people)).toEqual(new Set([ben.id]))
  expect((db as unknown as ReturnType<typeof d1>).sqlite.prepare("select distinct person from state").all()).toEqual([{ person: ben.id }])
})

test("a device's writes still to send when it's linked are written to the person it's linked to", async () => {
  const { device } = worker()
  const [phone, laptop] = [device("phone"), device("laptop")]
  let things = await exchanged(laptop, written({ by: "l", entries: {}, unsent: [] }, "dining-hall", "hoco", 5))
  // The laptop writes while it's offline, and is linked before it's back
  things = written(things, "parking-permit", "commuter", 7)
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  await phone.call("approve", code)
  things = await exchanged(laptop, things)
  expect(things.unsent).toEqual([])
  expect(things.entries).toMatchObject({ "parking-permit": { value: "commuter", at: 7 }, "dining-hall": { value: "hoco" } })
  expect(await thingsOf(phone)).toEqual(things.entries)
})

test("the code's message is plain and short: the code, how long it lasts, the link to verify, and what to do if it wasn't you", async () => {
  const { device, sent } = worker()
  await device("ana").call("sendCode", "ana@unh.edu")
  const [{ to, subject, text }] = sent
  const { code, token } = mailed(sent[0])
  expect(to).toBe("ana@unh.edu")
  expect(subject).toBe(`${code} is your notunh code`)
  expect(text.split("\n")[0]).toBe(code)
  expect(text).toContain("15 minutes")
  expect(text).toContain(`https://notunh.app/map/#verify=ana%40unh.edu:${token}`)
  expect(text.length).toBeLessThan(300)
})

test("a code the email service refuses to send says so, and the binding is given the sender", async () => {
  const given: unknown[] = []
  const { device } = worker({ MAIL_FROM: "codes@notunh.app", EMAIL: { send: async (message: unknown) => { given.push(message); throw Object.assign(new Error("suppressed"), { code: "E_RECIPIENT_SUPPRESSED" }) } } as unknown as SendEmail })
  vi.spyOn(console, "error").mockImplementation(() => {})
  expect((await device("ana").call("sendCode", "ana@unh.edu")).status).toBe(502)
  expect(given[0]).toMatchObject({ from: { email: "codes@notunh.app", name: "notunh" }, to: "ana@unh.edu" })
})

//#endregion

//#region Known bugs

for (const { key, list } of lists)
  test(`[SYNC-01] ${key}: linking two devices that each have items keeps both's, on both`, async () => {
    const { device } = worker()
    const [phone, laptop] = [device("phone"), device("laptop")]
    const [mine, theirs] = [list.named("mine"), list.named("theirs")]
    await send(phone, { [key]: { value: list.added(null, mine), at: 10, by: "p" } })
    await send(laptop, { [key]: { value: list.added(null, theirs), at: 20, by: "l" } })
    // Each has its own, before
    expect(list.items((await thingsOf(phone))[key].value)).toEqual([mine])
    expect(list.items((await thingsOf(laptop))[key].value)).toEqual([theirs])
    const { code } = await (await laptop.call("linkCode")).json() as { code: string }
    expect((await phone.call("approve", code)).status).toBe(200)
    for (const who of [phone, laptop])
      expect(list.items((await thingsOf(who))[key].value).toSorted()).toEqual([mine, theirs].toSorted())
  })

test("[SYNC-03] a device asking after its own code past its two minutes is told by the Worker that it expired, whatever the device's clock says", async () => {
  const { device } = worker()
  const laptop = device("laptop")
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  expect(await (await laptop.call("linked", code)).json()).toMatchObject({ linked: false })
  at(LINK_TTL - 1)
  expect(Object(await (await laptop.call("linked", code)).json()).expired ?? false).toBe(false)
  at(LINK_TTL)
  // Said as expired, or no longer a code of its at all, and never only when it was to
  const answer = await laptop.call("linked", code)
  expect(answer.status === 204 || Object(await answer.json()).expired === true).toBe(true)
})

test("[PIN-05] an event offering the same time twice is refused", async () => {
  const { device } = worker()
  const ana = device("ana")
  const [time, other] = timesOf(2)
  expect(await said(ana.call("makePin", newPin({ times: [time, other] })))).toBe(200)
  expect(await said(ana.call("makePin", newPin({ times: [time, { ...time }] })))).not.toBe(200)
  const pin = await made(ana, { times: [time, other] })
  expect(await said(edit(ana, pin, { times: [time, other, { ...other }] }))).not.toBe(200)
})

test("[PIN-11] the day's eleventh event and an address's ninth code in an hour are refused in their own words, as a refusal a page shows, not as too much at once", async () => {
  const { device } = worker()
  const ana = device("ana")
  for (let i = 0; i < MAX_PINS_A_DAY; i++)
    await made(ana)
  const eleventh = await ana.call("makePin", newPin())
  const words = eleventh.status === 200 ? Object(await eleventh.json()).refused : await eleventh.text()
  expect(words).toBe(`At most ${MAX_PINS_A_DAY} events a day`)
  for (let i = 0; i < SENDS_AN_HOUR; i++) {
    at(i * RESEND_AFTER)
    expect((await device(`asker-${i}`).call("sendCode", "ana@unh.edu")).status).toBe(200)
  }
  at(10 * 60_000)
  const ninth = await ana.call("sendCode", "ana@unh.edu")
  expect(ninth.status === 200 ? Object(await ninth.json()).refused : await ninth.text()).toMatch(/^Too many codes sent to that address; try again in \d+ min$/)
  // bruh/rpc takes a 429 for an error, shown as "… answered 429: …", and any other refusal's words as they are
  expect([eleventh.status, ninth.status]).not.toContain(429)
})

test("[PIN-14] an edit to fewer spots than are going is refused saying how many are", async () => {
  const { device } = worker()
  const [ana, bo, cy] = [device("ana"), device("bo"), device("cy")]
  const pin = await made(ana, { spots: 4 })
  for (const who of [bo, cy])
    await who.call("setGoing", pin.id, true)
  const refusal = await said(edit(ana, pin, { spots: 1 }))
  expect(typeof refusal).toBe("string")
  expect(refusal).toMatch(/\b2\b/)
})

test("[PIN-18] an event two hours past its end is no longer read by its id, nor gone to", async () => {
  const { device, nobody } = worker()
  const [ana, bo] = [device("ana"), device("bo")]
  const pin = await made(ana)
  at(pin.end - NOW + LINGER - 1)
  // Until then it's read, and gone to, as people run late
  expect((await nobody("pin", pin.id)).status).toBe(200)
  expect(await said(bo.call("setGoing", pin.id, true))).toBe(200)
  at(pin.end - NOW + LINGER)
  expect([(await nobody("pin", pin.id)).status, (await ana.call("pin", pin.id)).status]).toEqual([204, 204])
  expect(await said(device("cy").call("setGoing", pin.id, true))).toBe("No such event")
})

test("choosing an elapsed option leaves the poll open and another option available", async () => {
  const { device } = worker()
  const host = device("host")
  const times = [{ start: NOW + 100, end: NOW + 200 }, { start: soon() + LINGER, end: soon() + LINGER + 100 }]
  const pin = await made(host, { times })
  at(201 + LINGER)
  expect(await said(setTime(host, pin, 0))).toBe("That time has ended")
  const stillOpen = await (await host.call("pin", pin.id)).json() as Pin
  expect(stillOpen.chosen).toBeUndefined()
  expect(stillOpen.times).toEqual(times)
  expect(await (await setTime(host, pin, 1)).json()).toMatchObject({ chosen: 1, ...times[1] })
})

test("[PIN-27] deleting, pruning, and linking keep creations counted until the day has passed", async () => {
  const { env, device } = worker()
  const [phone, laptop] = [device("phone"), device("laptop")]
  const kept = newPin({ times: [{ start: NOW + DAY, end: NOW + DAY + 120_000 }] })
  await made(phone, kept)
  await made(phone, { times: [{ start: NOW + 100, end: NOW + 200 }] })
  for (let i = 2; i < MAX_PINS_A_DAY - 1; i++)
    await made(phone)
  const removed = await made(laptop)
  expect((await laptop.call("deletePin", removed.id)).status).toBe(204)
  const { code } = await (await laptop.call("linkCode")).json() as { code: string }
  expect((await phone.call("approve", code)).status).toBe(200)
  at(201 + LINGER)
  const db = drizzle(env.DB)
  const prune = () => db.batch(pruneSocial(db, Date.now()) as never)
  await prune()
  expect(rowsOf(env, "deleted_pin_creations")).toHaveLength(2)
  for (const who of [phone, laptop])
    expect((await who.call("makePin", newPin())).status).toBe(403)
  // One made already is there to ask for again, as when its answer was lost, however full the day is
  expect(await said(laptop.call("makePin", kept))).toBe(200)
  const tomorrow = newPin({ times: [{ start: NOW + DAY + 100, end: NOW + DAY + 200 }] })
  at(DAY - 1)
  expect((await laptop.call("makePin", tomorrow)).status).toBe(403)
  at(DAY)
  await prune()
  expect(rowsOf(env, "deleted_pin_creations")).toEqual([])
  expect(await said(laptop.call("makePin", tomorrow))).toBe(200)
})

test.prop([fc.scheduler()], { numRuns: 15 })(
  "simultaneous pin creations and a deletion by linked devices use only the one remaining slot",
  async scheduler => {
    const { env, device } = worker()
    const [phone, laptop] = [device("phone"), device("laptop")]
    const { code } = await (await laptop.call("linkCode")).json() as { code: string }
    expect((await phone.call("approve", code)).status).toBe(200)
    const removed = await made(laptop)
    for (let i = 1; i < MAX_PINS_A_DAY - 1; i++)
      await made(phone)
    const db = env.DB
    env.DB = scheduled(db, scheduler)
    const asking = Promise.all([
      phone.call("makePin", newPin()),
      laptop.call("makePin", newPin()),
      phone.call("deletePin", removed.id)
    ])
    await scheduler.waitFor(asking, async turn => {
      await new Promise(resolve => setTimeout(resolve, 1))
      return turn()
    })
    expect((await asking).map(answer => answer.status).toSorted()).toEqual([200, 204, 403])
    env.DB = db
    expect(rowsOf(env, "pins")).toHaveLength(MAX_PINS_A_DAY - 1)
    expect(rowsOf(env, "deleted_pin_creations")).toHaveLength(1)
  }
)

//#endregion
