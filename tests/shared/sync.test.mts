// Your things kept for you (src/shared/sync.mts): what may be sent, and the one rule of ours ahead of bruh/merge's order,
// by which the Worker keeps and a device takes: the newer write of each key wins, by version first, then by stamp, the
// same whichever order writes are heard in, and devices that write offline, with clocks that disagree, on code of
// different versions, and keep writing while they ask, all settle on what the Worker keeps once each has asked again,
// which a write of an older version never replaced a newer one's in. Of a list, every item added and none taken away
// is kept, whichever device added or took it away, from whatever copy, and in whatever order they're heard; a page of
// before still adds and takes away. That bruh/merge's order holds is its own tests'; how a page follows it is
// tests/shell/sync.test.mts's, and how the Worker does, tests/worker/social.test.mts's

import { expect } from "vitest"
import { test, fc } from "@fast-check/vitest"
import * as v from "valibot"
import { type Device as Things, toSend, written as writtenWhole } from "bruh/merge"
import { type Entries, type Entry, type Key, MAX_BYTES, SYNCED, SentEntries, LISTS, absorbedByVersion, isSynced, joinedByVersion, takenByVersion, written } from "../../src/shared/sync.mts"
import { versionOf } from "../../src/shared/format.mts"
import { type List, lists } from "./held.mts"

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

//#region Lists, an item at a time

/** An item of a list, as one may be named */
const itemOf = (list: List) =>
  fc.stringMatching(/^[a-z]{1,6}$/).map(list.named)

/** Two linked devices and the Worker, each device editing a key from its own copy and asking when told to */
const linkedPair = (key: Key) => {
  let kept: Entries = {}
  let now = 100
  const devices: Things[] = ["a", "b"].map(by => ({ by, entries: {}, unsent: [] }))
  return {
    /** A device edits the key as it has it, a moment after the last thing that happened */
    edit: (device: number, f: (value: unknown) => unknown) => {
      devices[device] = written(devices[device], key, f(devices[device].entries[key]?.value ?? null), now += 10)
    },
    /** One exchange of a device's with the Worker */
    ask: (device: number) => {
      const sent = toSend(devices[device])
      kept = absorbedByVersion(kept, sent, now += 1, now)
      devices[device] = takenByVersion(devices[device], sent, structuredClone(kept))
    },
    /** The key as each device and the Worker have it */
    values: () => [...devices.map(device => device.entries[key]?.value ?? null), kept[key]?.value ?? null]
  }
}

test("every key kept for you is a list of items or one value, and the lists are the keys the ledger names, each merged as one", () => {
  expect(lists.map(({ key }) => key).toSorted()).toEqual(["courses-saved", "dining-avoid", "dining-diets", "events-saved", "laundry-favorites", "map-goals"])
  expect(Object.keys(LISTS).toSorted()).toEqual(lists.map(({ key }) => key).toSorted())
})

/** A device's step with a list: an edit of one of its own items, or of the list as it was (the first device's alone), or an exchange */
const listOp = fc.record({ device: fc.nat(2), kind: fc.constantFrom("own", "base", "ask"), item: fc.nat(3), tick: fc.nat(5) })

for (const { key, list } of lists) {
  const items = fc.uniqueArray(itemOf(list), { minLength: 2, maxLength: 6 })

  test.prop([items, fc.boolean()])(`${key}: an item added on one device, then heard by the other before it adds its own, is on both with the other's, whichever asked first`, ([a, b, ...base], isFirst) => {
    const pair = linkedPair(key)
    for (const item of base)
      pair.edit(0, value => list.added(value, item))
    pair.ask(0)
    pair.ask(1)
    pair.edit(0, value => list.added(value, a))
    pair.ask(0)
    pair.ask(1)
    pair.edit(1, value => list.added(value, b))
    for (const device of isFirst ? [0, 1, 0, 1] : [1, 0, 1, 0])
      pair.ask(device)
    for (const value of pair.values())
      expect(list.items(value).toSorted()).toEqual([...base, a, b].toSorted())
  })

  test(`[SYNC-01] ${key}: items added on two linked devices, each from the list as it had it, as offline or left open, are both kept on each and by the Worker, whichever asks first, and one removed stays removed`, () => {
    fc.assert(fc.property(items, fc.boolean(), fc.boolean(), ([a, b, ...base], isFirst, isRemoving) => {
      const pair = linkedPair(key)
      for (const item of base)
        pair.edit(0, value => list.added(value, item))
      pair.ask(0)
      pair.ask(1)
      // Both have the list as it was, which already holds
      for (const value of pair.values())
        expect(list.items(value).toSorted()).toEqual(base.toSorted())
      // Each adds its own without hearing the other, and the first takes one away where there's one to take
      const gone = isRemoving ? base[0] : undefined
      pair.edit(0, value => list.added(gone === undefined ? value : list.removed(value, gone), a))
      pair.edit(1, value => list.added(value, b))
      for (const device of isFirst ? [0, 1, 0, 1] : [1, 0, 1, 0])
        pair.ask(device)
      for (const value of pair.values())
        expect(list.items(value).toSorted()).toEqual([...base.filter(item => item !== gone), a, b].toSorted())
    }))
  })

  test.prop([fc.array(fc.record({ skew: fc.integer({ min: -20, max: 20 }) }), { minLength: 3, maxLength: 3 }), fc.uniqueArray(fc.constantFrom("p", "q", "r", "s").map(list.named), { maxLength: 3 }), fc.array(listOp, { maxLength: 30 })])(
    `${key}: devices adding and taking away items apart, offline, from stale copies, and with clocks ahead or behind, all end with the same list, which has every item still added and none taken away`,
    (made, base, ops) => {
      let now = 100
      let kept: Entries = {}
      const devices = made.map(({ skew }, i) => ({ skew, things: { by: `d${i}`, entries: {}, unsent: [] } as Things }))
      const ask = (device: typeof devices[number]) => {
        const sent = toSend(device.things)
        kept = absorbedByVersion(kept, sent, now, now + device.skew)
        device.things = takenByVersion(device.things, sent, structuredClone(kept))
      }
      const edit = (device: typeof devices[number], f: (value: unknown) => unknown) => {
        device.things = written(device.things, key, f(device.things.entries[key]?.value ?? null), now + device.skew)
      }
      // The first has the list as it was, which the others hear
      for (const item of base)
        edit(devices[0], value => list.added(value, item))
      for (const device of devices)
        ask(device)
      /** Each item's last edit by the one device that may edit it: its own, or the first's of the base */
      const wanted = new Map(base.map(item => [item, true]))
      for (const { device: d, kind, item, tick } of ops) {
        now += tick
        const device = devices[d]
        const own = kind === "base" ? (d === 0 ? base[item % Math.max(1, base.length)] : undefined) : list.named("abc"[d] + "wxyz"[item])
        if (kind === "ask")
          ask(device)
        else if (own !== undefined) {
          const isThere = list.items(device.things.entries[key]?.value ?? null).includes(own)
          edit(device, value => isThere ? list.removed(value, own) : list.added(value, own))
          wanted.set(own, !isThere)
        }
      }
      for (let round = 0; round < 2; round++)
        for (const device of devices) {
          now += 1
          ask(device)
        }
      const items = list.items(kept[key]?.value ?? null).toSorted()
      expect(items).toEqual([...wanted].flatMap(([item, isThere]) => isThere ? [item] : []).toSorted())
      for (const device of devices) {
        expect(device.things.unsent).toEqual([])
        expect(device.things.entries[key]?.value ?? null).toEqual(kept[key]?.value ?? null)
      }
    }
  )

  test.prop([fc.array(fc.record({ device: fc.nat(2), item: fc.nat(3), isAdding: fc.boolean() }), { maxLength: 12 }), fc.array(fc.nat(2), { minLength: 1, maxLength: 4 })])(
    `${key}: two people's lists joined as a device is linked are the same whichever is first, and joined again change nothing`,
    (edits, cuts) => {
      // Three people, each a device writing its own copy alone
      const people: Things[] = ["a", "b", "c"].map(by => ({ by, entries: {}, unsent: [] }))
      edits.forEach(({ device, item, isAdding }, i) => {
        const value = people[device].entries[key]?.value ?? null
        people[device] = written(people[device], key, isAdding ? list.added(value, list.named("wxyz"[item])) : list.removed(value, list.named("wxyz"[item])), 10 + i * (cuts[i % cuts.length] + 1))
      })
      const [a, b, c] = people.map(person => person.entries)
      const values = (entries: Entries) =>
        list.items(entries[key]?.value ?? null).toSorted()
      expect(values(joinedByVersion(a, b))).toEqual(values(joinedByVersion(b, a)))
      expect(values(joinedByVersion(joinedByVersion(a, b), c))).toEqual(values(joinedByVersion(a, joinedByVersion(b, c))))
      const ab = joinedByVersion(a, b)
      expect(joinedByVersion(ab, b)[key]).toBe(ab[key])
      // What one has and the other never edited is kept, as the other never took it away
      const touched = (device: number) =>
        new Set(edits.filter(edit => edit.device === device).map(({ item }) => list.named("wxyz"[item])))
      for (const item of values(a).filter(item => !touched(1).has(item)))
        expect(values(ab)).toContain(item)
      for (const item of values(b).filter(item => !touched(0).has(item)))
        expect(values(ab)).toContain(item)
    }
  )

  test(`${key}: a page of before, writing the whole list as it has it, still adds and takes away, and a device writing after it from an older copy undoes neither`, () => {
    const [mine, theirs, gone, old] = [list.named("mine"), list.named("theirs"), list.named("gone"), list.named("old")]
    let kept: Entries = {}
    let fresh: Things = { by: "new", entries: {}, unsent: [] }
    fresh = written(fresh, key, list.added(list.added(null, gone), mine), 10)
    kept = absorbedByVersion(kept, toSend(fresh), 11)
    fresh = takenByVersion(fresh, toSend(fresh), structuredClone(kept))
    // The page of before has the list as kept, takes one away and adds one, and writes it whole as bruh/merge does
    const older = writtenWhole({ by: "old", entries: structuredClone(kept), unsent: [] }, key, list.added(list.removed(kept[key].value, gone), old), 20)
    kept = absorbedByVersion(kept, toSend(older), 21)
    expect(list.items(kept[key].value).toSorted()).toEqual([mine, old].toSorted())
    // Another device, from its copy of before then, adds its own
    fresh = written(fresh, key, list.added(fresh.entries[key].value, theirs), 25)
    kept = absorbedByVersion(kept, toSend(fresh), 26)
    expect(list.items(kept[key].value).toSorted()).toEqual([mine, old, theirs].toSorted())
  })
}

test("events-saved: saving a session from a copy that hadn't heard of an unfollow doesn't follow again, as an item left where it was keeps its mark", () => {
  let kept: Entries = {}
  const ask = (device: Things) => {
    const sent = toSend(device)
    kept = absorbedByVersion(kept, sent, 10_000)
    return takenByVersion(device, sent, structuredClone(kept))
  }
  let a: Things = { by: "a", entries: {}, unsent: [] }
  let b: Things = { by: "b", entries: {}, unsent: [] }
  a = written(a, "events-saved", { sessions: {}, follows: ["chess"] }, 1000)
  a = written(a, "events-saved", { sessions: { s1: 5 }, follows: ["chess"] }, 2000)
  a = ask(a)
  b = ask(b)
  b = written(b, "events-saved", { sessions: { s1: 5 }, follows: [] }, 3000)
  b = ask(b)
  // A, not having heard, saves another session
  a = written(a, "events-saved", { sessions: { s1: 5, s2: 6 }, follows: ["chess"] }, 4000)
  a = ask(a)
  expect(kept["events-saved"].value).toEqual({ sessions: { s1: 5, s2: 6 }, follows: [] })
})

test("a page of before's whole list, sent again as when its answer was lost, takes away nothing added since", () => {
  let kept: Entries = {}
  const older = writtenWhole({ by: "old", entries: {}, unsent: [] }, "laundry-favorites", ["a", "b"], 1000)
  kept = absorbedByVersion(kept, toSend(older), 1001)
  // Another device's add, made offline before it, is heard after
  const offline = written({ by: "new", entries: {}, unsent: [] }, "laundry-favorites", ["c"], 900)
  kept = absorbedByVersion(kept, toSend(offline), 1002)
  expect([...kept["laundry-favorites"].value as string[]].toSorted()).toEqual(["a", "b", "c"])
  kept = absorbedByVersion(kept, toSend(older), 1003)
  expect([...kept["laundry-favorites"].value as string[]].toSorted()).toEqual(["a", "b", "c"])
})

test("no item is kept marked later than the Worker's clock, so a device's clock far ahead can't win every write of it after", () => {
  const ahead = written({ by: "fast", entries: {}, unsent: [] }, "dining-diets", ["vegan"], Number.MAX_SAFE_INTEGER - 10)
  const kept = absorbedByVersion({}, toSend(ahead), 1000)
  expect(kept["dining-diets"].items?.vegan.at).toBe(1000)
  const later = written({ by: "slow", entries: structuredClone(kept), unsent: [] }, "dining-diets", [], 2000)
  expect(absorbedByVersion(kept, toSend(later), 2001)["dining-diets"].value).toEqual([])
})

test("retrying a fast device's write after a lost reply cannot revive an item someone else removed", () => {
  const key = "courses-saved"
  const phone = written({ by: "phone", entries: {}, unsent: [] }, key, ["MATH 425"], 10_000)
  const sent = toSend(phone)
  const added = absorbedByVersion({}, sent, 1000, 10_000)
  const laptop = written({ by: "laptop", entries: added, unsent: [] }, key, [], 1100)
  const removed = absorbedByVersion(added, toSend(laptop), 1200, 1100)

  // Sent again, the phone's clock measured as far ahead as before, a little off that, or not said at all
  expect(absorbedByVersion(removed, sent, 1300, 10_300)).toEqual(removed)
  expect(absorbedByVersion(removed, sent, 1400, 10_050)).toEqual(removed)
  expect(absorbedByVersion(removed, sent, 1500)).toEqual(removed)
  const savedAgain = written(takenByVersion(phone, sent, removed), key, ["MATH 425"], 10_600)
  expect(absorbedByVersion(removed, toSend(savedAgain), 1600, 10_600)[key].value).toEqual(["MATH 425"])
})

test.prop([
  fc.boolean(),
  fc.integer({ min: 1, max: 3_600_000 }),
  fc.integer({ min: 1, max: 60_000 }),
  fc.array(fc.record({ wait: fc.integer({ min: 1, max: 60_000 }), lag: fc.integer({ min: 0, max: 60_000 }), isClockSaid: fc.boolean() }), { minLength: 1, maxLength: 4 })
])(
  "a fast device's write of a list, by this code or a page of before's, sent again however its clock is measured then, never brings back an item another device took away since",
  (isMarked, ahead, gap, retries) => {
    const key = "courses-saved"
    const start = 1_000_000
    const phone = (isMarked ? written : writtenWhole)({ by: "phone", entries: {}, unsent: [] }, key, ["MATH 425", "CS 520"], start + ahead)
    const sent = toSend(phone)
    const added = absorbedByVersion({}, sent, start, start + ahead)
    const laptop = written({ by: "laptop", entries: structuredClone(added), unsent: [] }, key, ["CS 520"], start + gap)
    const removed = absorbedByVersion(added, toSend(laptop), start + gap, start + gap)
    expect(removed[key].value).toEqual(["CS 520"])
    let [kept, now] = [removed, start + gap]
    for (const { wait, lag, isClockSaid } of retries) {
      now += wait
      // The phone's clock as it asked, `lag` before the Worker took the request, or not said at all, as a page of before's wasn't
      kept = absorbedByVersion(kept, sent, now, isClockSaid ? now + ahead - lag : undefined)
      expect(kept[key].value).toEqual(["CS 520"])
    }
  }
)

//#endregion
