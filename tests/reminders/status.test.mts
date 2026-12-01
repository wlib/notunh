// How a reminder stands, and what it's for (src/reminders/status.mts), over every state the store can be in: what the
// Worker holds, what's pending, held or refused, and whether pushes reach the phone

import { expect } from "vitest"
import { test, fc } from "@fast-check/vitest"
import type { Command, Watch } from "../../src/reminders/watch.mts"
import type { Kept } from "../../src/reminders/reminder.mts"
import type { Visit } from "../../src/shared/visit.mts"
import { type Reach, type Standing, reminderFor, statusOf, targetOf } from "../../src/reminders/status.mts"

const IDS = ["r1", "r2", "r3"]
const REACHES: Reach[] = ["push", "ask", "denied", "install", "none"]
const WATCH: Watch = { at: 1_790_000_000, lead: 300 }

const ids = fc.subarray(IDS)
const command = (id: string): fc.Arbitrary<Command> =>
  fc.constantFrom<Command>({ kind: "set", id, watch: WATCH }, { kind: "cancel", id })

/** The document's queue and held as the store can have them: any watches held, commands pending, sets refused and fallbacks held */
const standing: fc.Arbitrary<Standing> = fc.record({ state: ids, pending: ids, refused: ids, held: ids }).chain(({ state, pending, refused, held }) =>
  fc.record({
    pending: fc.tuple(...pending.map(command)).map(commands => Object.fromEntries(commands.map((command, n) => [command.id, { n, command }]))),
    refused: fc.tuple(...refused.map(command)).map(commands => Object.fromEntries(commands.map(command => [command.id, { command, reason: "Too far ahead" }])))
  }).map(({ pending, refused }) => ({
    queue:     { state: Object.fromEntries(state.map(id => [id, WATCH])), pending, refused },
    held:      Object.fromEntries(held.map(id => [id, []])),
    reminders: {}
  }))
)

test.prop([standing, fc.constantFrom(...IDS), fc.constantFrom(...REACHES)])("a refused set says why, whatever else holds", (doc, id, reach) => {
  const status = statusOf(doc, id, reach)
  const refusal = doc.queue.refused[id]
  expect(status.kind === "refused").toBe(refusal?.command.kind === "set")
  if (status.kind === "refused")
    expect(status.reason).toBe(refusal.reason)
})

test.prop([standing, fc.constantFrom(...IDS), fc.constantFrom(...REACHES)])("where pushes can't reach the phone it won't arrive, however the Worker holds it, and says why", (doc, id, reach) => {
  const status = statusOf(doc, id, reach)
  if (status.kind !== "refused")
    expect(status.kind === "off").toBe(reach !== "push")
  if (status.kind === "off")
    expect(status.reach).toBe(reach)
})

test.prop([standing, fc.constantFrom(...IDS)])("reaching the phone, it's set only once the Worker holds its watch with nothing of it unanswered", (doc, id) => {
  const status = statusOf(doc, id, "push")
  if (status.kind === "refused")
    return
  const isHeld = Object.hasOwn(doc.queue.state, id) && !Object.hasOwn(doc.queue.pending, id) && !Object.hasOwn(doc.held, id)
  expect(status).toEqual({ kind: isHeld ? "set" : "pending" })
})

test.prop([standing, fc.constantFrom(...IDS), fc.constantFrom(...REACHES)])("a reminder the Worker forgot, holding and owing nothing of it, is never set", (doc, id, reach) => {
  const { [id]: _, ...state } = doc.queue.state
  expect(statusOf({ ...doc, queue: { ...doc.queue, state } }, id, reach).kind).not.toBe("set")
})

test.prop([standing, fc.constantFrom(...IDS)])("one whose push has come is set though the Worker dropped its watch, done with it, while nothing of it is owed", (doc, id) => {
  const { [id]: _, ...state } = doc.queue.state
  const told = { ...doc, queue: { ...doc.queue, state }, reminders: { [id]: { last: {} } } }
  const status = statusOf(told, id, "push")
  if (status.kind !== "refused")
    expect(status.kind).toBe(Object.hasOwn(doc.held, id) || Object.hasOwn(doc.queue.pending, id) ? "pending" : "set")
})

const visit = (place: string, where: string, arriveBy: number, occurrence?: string): Visit =>
  ({ destination: { place, where }, arriveBy, offset: 0, ...occurrence && { occurrence: { id: occurrence, title: occurrence } } })
const meeting = (crn: string, day: string, arriveBy: number) =>
  visit("Kingsbury Hall", "N343", arriveBy, `course:202610:${crn}:${day}:0`)
const queue = (section: string): Kept["queue"] => ({ section, next: [], complete: true, travel: 600, since: 0 })

const day = fc.integer({ min: 1, max: 28 }).map(day => `2026-10-${String(day).padStart(2, "0")}`)
const time = fc.integer({ min: 1_790_000_000_000, max: 1_800_000_000_000 })
const crn = fc.constantFrom("12496", "12497", "30011")

test.prop([crn, day, time, day, time])("a class's reminder is the section's, for one meeting or every one, so a class has one", (crn, oneDay, oneAt, everyDay, everyAt) => {
  const once = { way: "", visit: meeting(crn, oneDay, oneAt) }
  const every = { way: "", visit: meeting(crn, everyDay, everyAt), queue: queue(`202610:${crn}`) }
  expect(targetOf(once)).toBe(`class:202610:${crn}`)
  expect(targetOf(every)).toBe(targetOf(once))
  expect(reminderFor([every], targetOf(once))).toBe(every)
})

test.prop([crn, crn, day, time])("two sections' reminders are apart", (a, b, day, at) => {
  fc.pre(a !== b)
  expect(targetOf({ way: "", visit: meeting(a, day, at) })).not.toBe(targetOf({ way: "", visit: meeting(b, day, at) }))
})

test.prop([time, time, fc.string()])("an event's is its occasion, its place, room and time, and a place's is the place whatever the time", (a, b, way) => {
  const event = (at: number) => ({ way, visit: visit("MUB", "Theatre I", at, "pin1") })
  expect(targetOf(event(a)) === targetOf(event(b))).toBe(a === b)
  expect(targetOf({ way, visit: visit("MUB", "", a) })).toBe("place:MUB")
  expect(targetOf({ way, visit: visit("MUB", "", b) })).toBe(targetOf({ way, visit: visit("MUB", "", a) }))
})

test.prop([fc.string(), fc.string()])("a trip's is its way", (a, b) => {
  expect(targetOf({ way: a }) === targetOf({ way: b })).toBe(a === b)
  expect(reminderFor([{ way: a }], targetOf({ way: b }))).toEqual(a === b ? { way: a } : undefined)
})

test.prop([fc.constantFrom("stoke-1", "hoco-2"), fc.constantFrom("Washer 4", "Dryer 12"), fc.string()])("a laundry machine's is the machine's, whatever else it holds", (room, machine, way) => {
  const target = targetOf({ way, laundry: { room, machine }, visit: visit("Stoke Hall", "", 0) })
  expect(target).toBe(`laundry:${room}:${machine}`)
  expect(target).not.toBe(targetOf({ way, laundry: { room, machine: `${machine}0` } }))
})
