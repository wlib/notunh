// Your things kept for you (src/shared/sync.mts): what may be sent, and the one rule of ours ahead of bruh/merge's order,
// by which the Worker keeps and a device takes: the newer write of each key wins, by version first, then by stamp, the
// same whichever order writes are heard in, and devices that write offline, with clocks that disagree, on code of
// different versions, and keep writing while they ask, all settle on what the Worker keeps once each has asked again,
// which a write of an older version never replaced a newer one's in. That bruh/merge's order holds is its own tests';
// how a page follows it is tests/shell/sync.test.mts's, and how the Worker does, tests/worker/social.test.mts's

import { expect } from "vitest"
import { test, fc } from "@fast-check/vitest"
import * as v from "valibot"
import { type Device as Things, type Entries, type Entry, toSend, written } from "bruh/merge"
import { type Key, MAX_BYTES, SYNCED, SentEntries, absorbedByVersion, isSynced, takenByVersion } from "../../src/shared/sync.mts"
import { versionOf } from "../../src/shared/format.mts"

const stamp = { at: fc.nat(), by: fc.stringMatching(/^[\w-]{1,64}$/) }
const entry = fc.record({ ...stamp, value: fc.jsonValue().filter(value => JSON.stringify(value).length <= MAX_BYTES) })

test.prop([fc.dictionary(fc.constantFrom(...SYNCED), entry)])("entries of keys kept for you, each a stamp and a JSON value, are taken as they are", entries => {
  expect(v.parse(SentEntries, entries)).toEqual(entries)
})

test.prop([fc.dictionary(fc.constantFrom(...SYNCED), entry), fc.string().filter(key => !isSynced(key) && !["__proto__", "constructor", "prototype"].includes(key)), entry])(
  "one key that isn't kept for you refuses them all, so what's kept is never more than a key each",
  (entries, key, extra) => {
    expect(v.is(SentEntries, { ...entries, [key]: extra })).toBe(false)
  }
)

test("an entry without a value, with one too long, or stamped by nobody or at no time, is refused", () => {
  const ok = { value: "hoco", at: 5, by: "a" }
  expect(v.is(SentEntries, { "dining-hall": ok })).toBe(true)
  for (const bad of [{ at: 5, by: "a" }, { ...ok, value: "x".repeat(MAX_BYTES) }, { ...ok, at: -1 }, { ...ok, at: 1.5 }, { ...ok, by: "" }, { ...ok, by: "x".repeat(65) }, { ...ok, by: "not a device" }, { ...ok, at: "5" }])
    expect(v.is(SentEntries, { "dining-hall": bad })).toBe(false)
  expect(v.is(SentEntries, { "dining-hall": { ...ok, value: "x".repeat(MAX_BYTES - 2) } })).toBe(true)
})

/** Whether a write is newer than another, or than none, as main ordered them before this was bruh/merge's: of a newer version, else of the same and later, or as late and by a device that sorts after */
const isNewer = (a: Entry, b: Entry | undefined) => {
  if (!b)
    return true
  const [va, vb] = [versionOf(a.value), versionOf(b.value)]
  return va > vb || (va === vb && (a.at > b.at || (a.at === b.at && a.by > b.by)))
}

const key = fc.constantFrom(...SYNCED)
// A stamp is one write, so one value, of one version: the same stamp twice is the same write. Each writer a device
// of its own, whose writes arrive in any order
const write = fc.record({ key, at: fc.integer({ min: 0, max: 50 }), by: fc.constantFrom("a", "b", "c") })
  .map(({ key, at, by }) => ({ key, entry: { at, by, value: { [by]: at, ...at % 3 && { version: at % 3 } } } }))

test.prop([fc.array(fc.array(write, { maxLength: 4 }), { maxLength: 8 })])("the Worker keeps each key's newest write, by version and then by stamp, whatever order and batches writes come in, so a newer version's wins however early it was made and an older one's never does", batches => {
  let kept: Entries = {}
  for (const batch of batches)
    kept = absorbedByVersion(kept, Object.fromEntries(batch.map(({ key, entry }) => [key, entry])), 100)
  const sent = batches.flatMap(batch => Object.entries(Object.fromEntries(batch.map(({ key, entry }) => [key, entry]))).map(([key, entry]) => ({ key, entry })))
  for (const name of SYNCED) {
    const newest = sent.filter(({ key }) => key === name).map(({ entry }) => entry).reduce<Entry | undefined>((x, y) => isNewer(y, x) ? y : x, undefined)
    expect(kept[name] && { ...kept[name], wrote: undefined }).toEqual(newest && { ...newest, wrote: undefined })
  }
})

test.prop([write, write])("of two writes of a key one is newer unless they're the same, a newer version's first, so the Worker keeps the same of them whichever comes first", (a, b) => {
  const one = absorbedByVersion(absorbedByVersion({}, { [a.key]: a.entry }, 100), { [a.key]: { ...b.entry } }, 100)[a.key]
  const other = absorbedByVersion(absorbedByVersion({}, { [a.key]: { ...b.entry } }, 100), { [a.key]: a.entry }, 100)[a.key]
  expect(one.value).toEqual(other.value)
  if (versionOf(a.entry.value) > versionOf(b.entry.value))
    expect(one.value).toEqual(a.entry.value)
})

/** A device, running code that writes a version of every key, and leaves alone what it holds of a newer one */
type Device = { code: number, skew: number, things: Things }

const op = fc.oneof(
  fc.record({ kind: fc.constant("write" as const), device: fc.nat(2), key, value: fc.integer(), tick: fc.nat(5) }),
  fc.record({ kind: fc.constant("ask" as const), device: fc.nat(2), during: fc.option(fc.record({ key, value: fc.integer() }), { nil: undefined }), tick: fc.nat(5) })
)

test.prop([fc.array(fc.record({ skew: fc.integer({ min: -20, max: 20 }), code: fc.nat(2) }), { minLength: 3, maxLength: 3 }), fc.array(op, { maxLength: 40 })])("devices writing offline, with clocks ahead or behind, on code of different versions, and writing while they ask, all end with what the Worker keeps, which never goes back a version", (made, ops) => {
  let now = 100
  let kept: Entries = {}
  const devices: Device[] = made.map((device, i) => ({ ...device, things: { by: `d${i}`, entries: {}, unsent: [] } }))

  /** A write by a device's code, as its version, unless what it holds is of a newer one, which it leaves alone */
  const write = (device: Device, name: Key, wrote: unknown) => {
    if (versionOf(device.things.entries[name]?.value) > device.code)
      return false
    device.things = written(device.things, name, { wrote, ...device.code && { version: device.code } }, now + device.skew)
    return true
  }

  /** One exchange: what's unsent sent, the Worker keeping the newer, a write meanwhile, and the answer taken */
  const ask = (device: Device, during?: { key: Key, value: unknown }) => {
    const sent = toSend(device.things)
    const before = kept
    kept = absorbedByVersion(kept, sent, now, now + device.skew)
    // What's kept is never replaced by a write of an older version, however late it was made
    for (const name of SYNCED)
      expect(versionOf(kept[name]?.value)).toBeGreaterThanOrEqual(versionOf(before[name]?.value))
    const answer = structuredClone(kept)
    const wrote = during && write(device, during.key, during.value)
    device.things = takenByVersion(device.things, sent, answer)
    // A write made while asking is neither lost nor taken as sent
    if (during && wrote) {
      expect(device.things.entries[during.key].value).toMatchObject({ wrote: during.value })
      expect(device.things.unsent).toContain(during.key)
    }
  }

  for (const step of ops) {
    now += step.tick
    if (step.kind === "write")
      write(devices[step.device], step.key, step.value)
    else
      ask(devices[step.device], step.during)
  }
  // Everyone asks twice more, writing nothing: once to send, once to hear the rest
  for (let round = 0; round < 2; round++)
    for (const device of devices) {
      now += 1
      ask(device)
    }

  for (const device of devices) {
    expect(device.things.unsent).toEqual([])
    for (const name of SYNCED)
      expect(device.things.entries[name]?.value).toEqual(kept[name]?.value)
  }
})

test("an answer that comes late, holding a key as it was before a newer version's write was taken here, takes nothing back", () => {
  const things: Things = { by: "p", entries: { "courses-saved": { value: { version: 2, keys: ["a"] }, at: 5, by: "q" } }, unsent: [] }
  const late = { "courses-saved": { value: ["b"], at: 9, by: "r" } }
  expect(takenByVersion(things, {}, late).entries["courses-saved"].value).toEqual({ version: 2, keys: ["a"] })
  // And a newer version's write is taken however early its stamp
  const newer = { "courses-saved": { value: { version: 3, keys: ["c"] }, at: 1, by: "s" } }
  expect(takenByVersion(things, {}, newer).entries["courses-saved"]).toEqual(newer["courses-saved"])
})
