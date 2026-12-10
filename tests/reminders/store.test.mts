// What the phone keeps of its reminders (src/reminders/browser/store.mts): one document in Cache Storage that tabs and
// the service worker share, each a context of its own here, the modules loaded afresh over the same storage; one
// device made however many ask at once; what tabs do at once all kept; what the Worker's answers make of the
// reminders, as pure steps against the deciding side itself (bruh/propose's `decide`), which agree with the Worker
// once everything's answered, whatever was edited, refused or never answered meanwhile; storage that fails refusing
// every read and edit, with nothing changed; what versions 3 and 2 kept made
// the document; and a page of theirs still open beside this version, under the one lock, never writing over what this
// version keeps nor making a device of its own

import { expect, vi, beforeEach, afterEach } from "vitest"
import { test, fc } from "@fast-check/vitest"
import { flush } from "bruh/reactive"
import { type Answer, type Decided, type Decision, decide, toSend } from "bruh/propose"
import { type Kept, laundryOf, watchOf } from "../../src/reminders/reminder.mts"
import { type Command, type Watches, commanded } from "../../src/reminders/watch.mts"
import { type Reminders, CACHE, ENTRY, MAX_KEPT, OLD, RETIRED, answered, cancelled, dismissed, migrate, migrate4, reconciled, set } from "../../src/reminders/browser/store.mts"
import { inCache, kept as kept4 } from "bruh/kept"
import { browserStorage } from "./browser.mts"

const NOW = 1_790_000_000
let storage: ReturnType<typeof browserStorage>

const stub = () => {
  // A Worker whose cookie keeps no device of this browser's
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }))
  vi.stubGlobal("caches", storage.caches)
  vi.stubGlobal("navigator", { locks: storage.locks })
  vi.stubGlobal("BroadcastChannel", storage.BroadcastChannel)
}

beforeEach(() => {
  storage = browserStorage()
  stub()
})

afterEach(() => vi.unstubAllGlobals())

/** A context of the phone's, as a tab or the service worker: the store loaded afresh over the same storage */
const context = async () => {
  vi.resetModules()
  return import("../../src/reminders/browser/store.mts")
}

/** Lets what's queued run, as the notices between contexts arrive a task later */
const idle = async () => {
  for (let i = 0; i < 4; i++)
    await new Promise(resolve => setTimeout(resolve))
  flush()
}

const kept = (id: string, headsUp = 300): Kept => ({
  id, from: { lat: 43.13, lon: -70.93, name: "Here" }, to: { lat: 43.14, lon: -70.94, name: "MUB" }, way: "w",
  legs: [{ kind: "walk", walk: 240, to: "Kingsbury Hall" }, { kind: "ride", trip: "t", route: "3", stop: "101", routeName: "3", stopName: "Kingsbury Hall", scheduled: NOW, expected: NOW, isLive: true }, { kind: "walk", walk: 60, to: "MUB" }],
  start: NOW - 300, end: NOW + 900, headsUp
})

/** What's stored at the document's entry */
const stored = (cache: string) =>
  storage.entriesOf(cache).get(ENTRY) as { version: number, revision: number, document: Reminders } | undefined

test("two tabs asking for the device at once, as when each sets its first reminder, get the one device, kept as one JSON entry in a cache of its own", async () => {
  const [a, b] = [await context(), await context()]
  expect(await a.deviceKept()).toBeUndefined()
  const [one, other] = await Promise.all([a.device(), b.device()])
  expect(one).toEqual(other)
  expect(one.id).toMatch(/^[\w-]{22}$/)
  expect(one.secret).toMatch(/^[\w-]{43}$/)
  expect(await a.device()).toEqual(one)
  expect([...storage.entriesOf(a.CACHE).keys()].sort()).toEqual([OLD, ENTRY].sort())
  expect(stored(a.CACHE)).toMatchObject({ version: 5, document: { device: one, reminders: {} } })
  // Where nothing was kept before, the old entry is retired empty, so a page of before can't make a device of its own
  expect(storage.entriesOf(a.CACHE).get(OLD)).toBe(`${RETIRED}null`)
})

const op = fc.oneof(
  fc.record({ kind: fc.constant("keep" as const), context: fc.nat(2), id: fc.constantFrom("r1", "r2", "r3"), headsUp: fc.constantFrom(120, 300) }),
  fc.record({ kind: fc.constant("cancel" as const), context: fc.nat(2), id: fc.constantFrom("r1", "r2", "r3") })
)

test.prop([fc.array(fc.array(op, { minLength: 1, maxLength: 4 }), { maxLength: 8 })], { numRuns: 30 })("whatever tabs and the service worker do at once, each edit is of what the one before left, in whichever order the lock takes them, so nothing of another's is lost, and every context comes to show all of it", async batches => {
  storage = browserStorage()
  stub()
  const contexts = [await context(), await context(), await context()]
  await contexts[0].device()
  for (const { reminders } of contexts)
    reminders.value.peek()
  /** The document as the edits make it, applied in the order they were asked */
  let expected: Reminders = (await contexts[0].reminders.read())
  for (const batch of batches) {
    // Each batch is contexts acting at once, which the lock takes in the order they reach it
    await Promise.all(batch.map(op => {
      const edit = (doc: Reminders) => op.kind === "keep" ? set(doc, kept(op.id, op.headsUp)) : cancelled(doc, op.id)
      expected = edit(expected)
      return contexts[op.context].reminders.edit(edit)
    }))
    expect(stored(contexts[0].CACHE)!.document).toEqual(expected)
    await idle()
    for (const { reminders } of contexts)
      expect(reminders.value.peek()).toEqual(expected)
  }
})

//#region What the Worker's answers make of the reminders

const DEVICE = { id: "d", secret: "s" }
const fresh = (): Reminders => ({ device: DEVICE, queue: { state: {}, v: 0, as: DEVICE.id, n: 0, pending: {}, refused: {} }, reminders: {}, held: {} })
const LIMITS = { pending: 32, bytes: 1024 }
/** The lead of a reminder's watch with the most heads-up, which this Worker refuses */
const REFUSED = watchOf(kept("x", 600)).lead
/** The Worker's rules, as far as these tests need them: a watch of that lead is refused, anything else taken */
const deciding = (watches: Watches, command: Command): Decision<Watches> =>
  command.kind === "set" && command.watch.lead === REFUSED ? { refused: "Not that one" } : { state: commanded(watches, command) }
const sameWatch = (reminder: Kept | undefined, watch: Watches[string] | undefined) =>
  JSON.stringify(reminder && watchOf(reminder)) === JSON.stringify(watch)

const id = fc.constantFrom("r1", "r2")
/** What the phone does to a reminder, and what comes of a sync: answered, decided with the answer never heard, or never reached */
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("set" as const), id, headsUp: fc.constantFrom(120, 300, 600) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("cancel" as const), id }) },
  { weight: 4, arbitrary: fc.record({
    kind:      fc.constant("sync" as const),
    fate:      fc.constantFrom("heard" as const, "unheard" as const, "unreached" as const),
    // What's edited while the Worker is asked, before its answer is taken in
    meanwhile: fc.option(fc.record({ id, headsUp: fc.option(fc.constantFrom(120, 300, 600), { nil: undefined }) }), { nil: undefined })
  }) }
)

test.prop([fc.array(step, { maxLength: 40 })], { numRuns: 2_000 })("however reminders are set, planned again and cancelled while the Worker is asked, whatever it refuses and whichever answers never come, a reminder not pending is shown as the Worker last said it holds it, an answer never restores over a newer edit, and once everything's answered the phone and the Worker hold the same", steps => {
  let doc = fresh()
  let decided: Decided<Watches> = { state: {}, v: 1, proposers: {} }
  const edit = (id: string, headsUp?: number) =>
    doc = headsUp === undefined ? cancelled(doc, id) : set(doc, kept(id, headsUp))
  const invariant = () => {
    for (const [id, reminder] of Object.entries(doc.reminders))
      if (!Object.hasOwn(doc.queue.pending, id))
        expect(sameWatch(reminder, doc.queue.state[id])).toBe(true)
  }
  const sync = (fate: "heard" | "unheard" | "unreached", meanwhile?: () => void) => {
    let answer: Answer<Watches> | undefined
    if (fate !== "unreached")
      ({ decided, answer } = decide(decided, DEVICE.id, toSend(doc.queue), deciding, LIMITS))
    meanwhile?.()
    if (!answer || fate === "unheard")
      return
    const before = doc
    doc = answered(doc, answer)
    // A reminder edited since what was decided stays as edited
    for (const [id, { n }] of Object.entries(before.queue.pending))
      if (n > answer.through!)
        expect(doc.reminders[id]).toEqual(before.reminders[id])
  }
  for (const step of steps) {
    if (step.kind === "set")
      edit(step.id, step.headsUp)
    else if (step.kind === "cancel")
      edit(step.id)
    else {
      const { meanwhile } = step
      sync(step.fate, meanwhile && (() => edit(meanwhile.id, meanwhile.headsUp)))
    }
    invariant()
  }
  // Synced until nothing's left, every answer heard, and what the Worker holds with nothing here to show for it
  // cancelled, as catching up does
  for (let syncs = 0; syncs < 4 && Object.keys(doc.queue.pending).length; syncs++)
    sync("heard")
  doc = reconciled(doc)
  for (let syncs = 0; syncs < 4 && Object.keys(doc.queue.pending).length; syncs++)
    sync("heard")
  expect(doc.queue.pending).toEqual({})
  expect(doc.held).toEqual({})
  expect(Object.keys(doc.reminders).sort()).toEqual(Object.keys(decided.state).sort())
  for (const [id, watch] of Object.entries(decided.state))
    expect(sameWatch(doc.reminders[id], watch)).toBe(true)
})

test("a set's answer is made of its reminder in the edit that takes it in: taken, it's set; refused, it's what the Worker holds, or gone, with why; and a refusal of a set since replaced touches nothing", () => {
  let decided: Decided<Watches> = { state: {}, v: 1, proposers: {} }
  const answerOf = (doc: Reminders) => {
    let answer: Answer<Watches>
    ({ decided, answer } = decide(decided, DEVICE.id, toSend(doc.queue), deciding, LIMITS))
    return answer
  }
  const first = set(fresh(), kept("r1", 600))
  expect(Object.keys(first.held)).toEqual(["r1"])
  // Refused at first: nothing of it is shown, and why is kept beside it until it's dismissed
  const refused = answered(first, answerOf(first))
  expect(refused.reminders).toEqual({})
  expect(refused.queue.refused.r1.reason).toBe("Not that one")
  expect(dismissed(refused, "r1").queue.refused).toEqual({})
  // Taken: it's set, held for nothing
  const again = set(refused, kept("r1"))
  const settled = answered(again, answerOf(again))
  expect(settled).toMatchObject({ reminders: { r1: kept("r1") }, held: {}, queue: { pending: {}, refused: {} } })
  // Planned again, refused: what the Worker holds is shown again. Planned again before an answer, a late refusal
  // of the plan before touches nothing
  const replanned = set(settled, kept("r1", 600))
  const late = answerOf(replanned)
  const newer = set(replanned, kept("r1", 120))
  expect(answered(newer, late).reminders.r1).toEqual(kept("r1", 120))
  expect(answered(replanned, late).reminders.r1).toEqual(kept("r1"))
  // The same watch again is nothing to tell, though what's kept of the reminder may have changed
  const shown = { ...kept("r1"), last: { v: 1 as const, reminder: "r1", kind: "due" as const, seen: { time: NOW, band: 60, isLive: true, status: "coming" as const }, at: NOW } }
  expect(set(settled, shown)).toMatchObject({ reminders: { r1: shown }, queue: { pending: {} } })
})

test("a reminder set and planned again before either is sent is sent once, as last planned, and taken: the first, never sent, can't make the second wait on it", () => {
  let decided: Decided<Watches> = { state: {}, v: 1, proposers: {} }
  const offline = set(set(fresh(), kept("r1")), kept("r1", 120))
  expect(Object.values(offline.queue.pending)).toEqual([{ n: 2, command: { kind: "set", id: "r1", watch: watchOf(kept("r1", 120)) } }])
  let answer: Answer<Watches>
  ({ decided, answer } = decide(decided, DEVICE.id, toSend(offline.queue), deciding, LIMITS))
  const online = answered(offline, answer)
  expect(decided.state).toEqual({ r1: watchOf(kept("r1", 120)) })
  expect(online).toMatchObject({ reminders: { r1: kept("r1", 120) }, held: {}, queue: { pending: {}, refused: {} } })
})

test("a set the Worker took whose answer was lost, then an edit of it the Worker refuses, leaves the reminder the Worker holds, shown and nothing more to ask", () => {
  let decided: Decided<Watches> = { state: {}, v: 1, proposers: {} }
  let doc = set(fresh(), kept("r1"))
  // Taken, and the answer lost
  decided = decide(decided, DEVICE.id, toSend(doc.queue), deciding, LIMITS).decided
  doc = set(doc, kept("r1", 600))
  const refused = decide(decided, DEVICE.id, toSend(doc.queue), deciding, LIMITS)
  expect(Object.keys(refused.decided.state)).toEqual(["r1"])
  doc = answered(doc, refused.answer)
  expect(doc.reminders).toEqual({ r1: kept("r1") })
  expect(doc.queue.pending).toEqual({})
  expect(doc.queue.refused.r1.reason).toBe("Not that one")
  expect(doc.held).toEqual({})
})

test("a set refused in place of a cancel the Worker never heard leaves nothing shown, and catching up cancels the watch the Worker still holds", () => {
  let decided: Decided<Watches> = { state: {}, v: 1, proposers: {} }
  const synced = (doc: Reminders) => {
    let answer: Answer<Watches>
    ({ decided, answer } = decide(decided, DEVICE.id, toSend(doc.queue), deciding, LIMITS))
    return answered(doc, answer)
  }
  const held = synced(set(fresh(), kept("r1")))
  const refused = synced(set(cancelled(held, "r1"), kept("r1", 600)))
  expect(refused.reminders).toEqual({})
  expect(refused.queue.refused.r1.reason).toBe("Not that one")
  expect(refused.queue.pending).toEqual({})
  expect(reconciled(refused).queue.pending.r1.command).toEqual({ kind: "cancel", id: "r1" })
  expect(synced(reconciled(refused)).queue.pending).toEqual({})
  expect(decided.state).toEqual({})
})

test("a phone keeps only so many reminders at once, those whose cancel is still to be told among them, so what a phone long offline piles up has an end", () => {
  let doc = fresh()
  for (let i = 0; i < MAX_KEPT; i++)
    doc = cancelled(set(doc, kept(`r${i}`)), `r${i}`)
  expect(() => set(doc, kept("one-more"))).toThrow("Too many reminders")
  // One whose cancel is pending can be set again
  expect(set(doc, kept("r3", 120)).queue.pending.r3.command.kind).toBe("set")
  expect(Object.keys(doc.queue.pending)).toHaveLength(MAX_KEPT)
})

//#endregion

test("storage that fails, as in private browsing or when full, refuses every read and edit with nothing changed, here or stored, so no tab makes a device of its own nor keeps a reminder no other context will hear of; once it works, everything stands as it was stored", async () => {
  const store = await context()
  const device = await store.device()
  await store.reminders.edit(doc => set(doc, kept("r1")))
  const before = stored(store.CACHE)
  const shown = store.reminders.value.peek()
  storage.setFailing(true)
  await expect(store.deviceKept()).rejects.toBeInstanceOf(DOMException)
  await expect(store.reminders.edit(doc => set(doc, kept("r2")))).rejects.toBeInstanceOf(DOMException)
  expect(store.reminders.error.peek()).toBeInstanceOf(DOMException)
  expect(store.reminders.value.peek()).toEqual(shown)
  expect(stored(store.CACHE)).toEqual(before)
  // A context that never read it before storage failed has no document at all, rather than one with a device of its own
  const other = await context()
  await expect(other.device()).rejects.toBeInstanceOf(DOMException)
  storage.setFailing(false)
  await store.reminders.edit(doc => cancelled(doc, "r1"))
  expect(store.reminders.error.peek()).toBeUndefined()
  expect(stored(store.CACHE)!.document).toMatchObject({ reminders: {}, queue: { pending: { r1: { n: 2, command: { kind: "cancel", id: "r1" } } } } })
  expect(await other.device()).toEqual(device)
  expect(stored(store.CACHE)!.document.device).toEqual(device)
})

//#region What versions 3 and 2 kept

const device = { id: "AJikgiLS5iAldoCJ-ZWM2w", secret: "054QSc6VenuGjYvd9tuQB3PYiak9BNliRsV4Brc5YRM" }
const old = fc.record({
  version:   fc.constantFrom(2, 3),
  device:    fc.option(fc.constant(device), { nil: undefined }),
  reminders: fc.uniqueArray(fc.record({ id: fc.constantFrom("r1", "r2", "r3", "r4"), state: fc.constantFrom("setting" as const, "set" as const, "cancelling" as const), headsUp: fc.constantFrom(120, 300) }), { selector: ({ id }) => id, maxLength: 4 })
}).map(({ reminders, ...doc }) => ({ ...doc, reminders: reminders.map(({ id, state, headsUp }) => ({ ...kept(id, headsUp), state })) }))

test.prop([old])("what version 3 or 2 kept is the document: the device; each reminder not being cancelled kept whole; each set one's watch as the Worker holds it; each setting one's set and each cancelling one's cancel pending, as neither may have reached the Worker; the same however often it's read", stored => {
  const doc = migrate(stored)
  expect(migrate(structuredClone(stored))).toEqual(doc)
  expect(doc.device).toEqual(stored.device)
  const of = (state: string) => stored.reminders.filter(reminder => reminder.state === state).map(({ state, ...reminder }) => reminder)
  expect(doc.reminders).toEqual(Object.fromEntries([...of("set"), ...of("setting")].map(reminder => [reminder.id, reminder])))
  expect(doc.queue.state).toEqual(Object.fromEntries(of("set").map(reminder => [reminder.id, watchOf(reminder)])))
  expect(Object.values(doc.queue.pending).map(({ command }) => command).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    ...of("setting").map(reminder => ({ kind: "set", id: reminder.id, watch: watchOf(reminder) })),
    ...of("cancelling").map(({ id }) => ({ kind: "cancel", id }))
  ].sort((a, b) => a.id.localeCompare(b.id)))
  // Not yet told who it is, so the Worker says before it decides anything
  expect(doc.queue.as).toBeUndefined()
})

test("what another version kept is only its device, whose Worker object still holds the old watches, to end them with", () => {
  const empty = { ...fresh(), device: undefined, queue: { ...fresh().queue, as: undefined } }
  expect(migrate({ version: 1, device, reminders: [] })).toEqual({ ...empty, device })
  for (const other of [{ version: 1, reminders: [] }, "garbage", null])
    expect(migrate(other)).toEqual(empty)
})

test("a page asks the Worker's cookie for its device once however many ask, again only where it couldn't reach it, makes none while it can't, and still sees a device made since", async () => {
  let answer: () => Response | Promise<Response> = () => { throw new TypeError("Failed to fetch") }
  const asked = vi.fn(async () => answer())
  vi.stubGlobal("fetch", asked)
  const store = await context()
  // Unreachable, as offline: none, and asked again the next time; and no device is made, as the cookie may keep one
  expect(await store.recovered()).toBeUndefined()
  await expect(store.device()).rejects.toThrow()
  expect(await store.deviceKept()).toBeUndefined()
  answer = () => new Response(null, { status: 204 })
  expect(await Promise.all([store.recovered(), store.recovered(), store.deviceKept()])).toEqual([undefined, undefined, undefined])
  expect(await store.recovered()).toBeUndefined()
  expect(asked).toHaveBeenCalledTimes(3)
  // A device made since is the one every later ask sees, without asking the cookie again
  const made = await store.device()
  expect(await store.device()).toEqual(made)
  expect(asked).toHaveBeenCalledTimes(3)

  // Another page, whose storage was cleared, takes back what the cookie keeps, once
  storage = browserStorage()
  stub()
  vi.stubGlobal("fetch", asked)
  const cleared = await context()
  answer = () => Response.json({ device: made.id, secret: made.secret })
  expect(await Promise.all([cleared.recovered(), cleared.device(), cleared.device()])).toEqual([made, made, made])
  expect(asked).toHaveBeenCalledTimes(4)
})

test("what version 3 kept is made the document the first time any context reads it, written as 5 before anyone has it, its old entry retired, what it held kept after the mark", async () => {
  const store = await context()
  const three = { version: 3, device, reminders: [{ ...kept("r1"), state: "set" }, { ...kept("r2"), state: "setting" }, { ...kept("r3"), state: "cancelling" }] }
  storage.put(store.CACHE, OLD, three)
  expect(await store.deviceKept()).toEqual(device)
  // Read, it's retired already, so a page of before can't write over it
  expect(storage.entriesOf(store.CACHE).get(OLD)).toBe(RETIRED + JSON.stringify(three))
  expect(stored(store.CACHE)).toMatchObject({ version: 5, document: { device, reminders: { r1: kept("r1"), r2: kept("r2") }, held: { r2: [] }, queue: { pending: { r2: { command: { kind: "set" } }, r3: { command: { kind: "cancel" } } } } } })
  // Another context reads what was made, and makes nothing again
  const other = await context()
  expect((await other.reminders.read()).reminders.r2).toEqual(kept("r2"))
  expect(stored(store.CACHE)!.revision).toBe(1)
})

test("what a newer version of the app keeps is left as it is: this one reads and writes nothing of it, and says so", async () => {
  const store = await context()
  const newer = { version: 6, revision: 3, document: { device, reminders: {}, more: "of a shape this version doesn't know" } }
  storage.put(store.CACHE, ENTRY, newer)
  await expect(store.deviceKept()).rejects.toMatchObject({ name: "VersionError" })
  await expect(store.device()).rejects.toMatchObject({ name: "VersionError" })
  await expect(store.reminders.edit(doc => set(doc, kept("r1")))).rejects.toMatchObject({ name: "VersionError" })
  expect(storage.entriesOf(store.CACHE).get(ENTRY)).toEqual(newer)
})

//#endregion

//#region A page of before, still open beside this version

/** A page of version 3's, still open, over the same storage: its store as it ran it (older.mts) */
const older = async () => {
  vi.resetModules()
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }))
  return import("./older.mts")
}

const oldReminder = (id: string, state: "setting" | "set" | "cancelling" = "setting") =>
  ({ ...kept(id), state })

test("this version over a page of before: what it kept is taken in, and from the first look on its page can neither read nor write, so it never writes over this version's document nor makes a device of its own", async () => {
  const old = await older()
  const { id } = await old.device()
  await old.keep(oldReminder("r1"))
  const store = await context()
  expect((await store.deviceKept())?.id).toBe(id)
  await expect(old.keep(oldReminder("r2"))).rejects.toThrow()
  await expect(old.deviceKept()).rejects.toThrow()
  await expect(old.device()).rejects.toThrow()
  await expect(old.forgetAll()).rejects.toThrow()
  expect(stored(store.CACHE)).toMatchObject({ document: { device: { id }, reminders: { r1: kept("r1") } } })
})

test("a page of before over this version: once this version has written, even where nothing was kept before, the old page can't start afresh with a device of its own", async () => {
  const store = await context()
  const made = await store.device()
  const old = await older()
  await expect(old.device()).rejects.toThrow()
  await expect(old.keep(oldReminder("r1"))).rejects.toThrow()
  const again = await context()
  expect(await again.deviceKept()).toEqual(made)
  expect((await again.reminders.read()).reminders).toEqual({})
})

const mixed = fc.oneof(
  fc.record({ kind: fc.constant("old keep" as const), id: fc.constantFrom("r1", "r2") }),
  fc.record({ kind: fc.constant("old device" as const) }),
  fc.record({ kind: fc.constant("look" as const) }),
  fc.record({ kind: fc.constant("keep" as const), id: fc.constantFrom("r3", "r4") }),
  fc.record({ kind: fc.constant("device" as const) })
)

test.prop([fc.array(fc.array(mixed, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 6 })], { numRuns: 40 })("pages of before and of this version acting at once, under the lock they share, end with one device, and every reminder either kept was kept by this version, the old page's taken in where it wrote before this version first looked", async batches => {
  storage = browserStorage()
  stub()
  const old = await older()
  const store = await context()
  const taken: string[] = []
  const devices = new Set<string>()
  for (const batch of batches)
    await Promise.all(batch.map(async op => {
      if (op.kind === "old keep")
        await old.keep(oldReminder(op.id)).then(() => taken.push(op.id), () => {})
      else if (op.kind === "old device")
        await old.device().then(({ id }) => devices.add(id), () => {})
      else if (op.kind === "look")
        await store.deviceKept()
      else if (op.kind === "keep")
        await store.reminders.edit(doc => set(doc, kept(op.id))).then(() => taken.push(op.id))
      else
        devices.add((await store.device()).id)
    }))
  const fresh = await context()
  const local = stored(fresh.CACHE)?.document
  const device = await fresh.deviceKept()
  // One device, whichever page made it
  expect(devices.size).toBeLessThanOrEqual(1)
  if (device)
    expect(devices.has(device.id) || devices.size === 0).toBe(true)
  // Nothing either page kept is lost, once this version has written
  if (local)
    expect(Object.keys(local.reminders).sort()).toEqual([...new Set(taken)].sort())
  // The old entry is retired, keeping what it held
  if (local)
    expect(String(storage.entriesOf(fresh.CACHE).get(OLD))).toMatch(new RegExp(`^${RETIRED}`))
})

//#endregion

//#region A page of version 4, still open beside this version

/** A page of version 4's, still open, over the same storage: the same document by bruh/kept, as version 4 */
const fourOf = () =>
  kept4<Reminders>(inCache({ cache: CACHE, key: ENTRY, lock: "notunh-reminders" }), { version: 4, initial: () => ({ queue: { state: {}, v: 0, n: 0, pending: {}, refused: {} }, reminders: {}, held: {} }) })

const laundry = (id: string): Kept => laundryOf(id, { lat: 43.14, lon: -70.93, name: "Stoke" }, { room: "stoke-1", machine: "Washer 4" }, NOW + 1800)

test.prop([fc.uniqueArray(fc.constantFrom("r1", "r2", "r3", "r4"), { maxLength: 4 }), fc.subarray(["r1", "r2", "r3", "r4"])], { numRuns: 50 })("whatever version 4 kept is version 5's document as it was, written as 5 the first time it's read, and edited on from there", async (ids, cancels) => {
  const four = fourOf()
  for (const id of ids)
    await four.edit(doc => set(doc, kept(id)))
  for (const id of cancels)
    await four.edit(doc => cancelled(doc, id))
  const before = stored(CACHE)
  const store = await context()
  expect(await store.reminders.read()).toEqual(before?.document ?? (await store.reminders.read()))
  expect(stored(CACHE)).toMatchObject({ version: 5, revision: 1 })
  expect(migrate4(before)).toEqual(before?.document)
  await store.reminders.edit(doc => set(doc, laundry("l1")))
  expect(stored(CACHE)!.document.reminders.l1).toEqual(laundry("l1"))
})

test("a version 4 page still open writes as it did until version 5 first reads, which takes in what it wrote; from then on it can neither read nor write, so it never drops what 5 keeps of a laundry machine", async () => {
  const four = fourOf()
  await four.edit(doc => set(doc, kept("r1")))
  const store = await context()
  expect(Object.keys((await store.reminders.read()).reminders)).toEqual(["r1"])
  await store.reminders.edit(doc => set(doc, laundry("l1")))
  const after = stored(CACHE)
  await expect(four.edit(doc => set(doc, kept("r2")))).rejects.toMatchObject({ name: "VersionError" })
  await expect(four.edit(doc => cancelled(doc, "l1"))).rejects.toMatchObject({ name: "VersionError" })
  await expect(four.read()).rejects.toMatchObject({ name: "VersionError" })
  expect(stored(CACHE)).toEqual(after)
  expect(after!.document.reminders.l1).toEqual(laundry("l1"))
})

const four = fc.oneof(
  fc.record({ kind: fc.constant("four keep" as const), id: fc.constantFrom("r1", "r2", "r3") }),
  fc.record({ kind: fc.constant("four cancel" as const), id: fc.constantFrom("r1", "r2", "r3") }),
  fc.record({ kind: fc.constant("look" as const) }),
  fc.record({ kind: fc.constant("laundry" as const), id: fc.constantFrom("l1", "l2") })
)

test.prop([fc.array(fc.array(four, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 6 })], { numRuns: 40 })("pages of version 4 and 5 acting at once, under the lock they share: every edit 4 made before 5 first looked is kept, none after, and nothing 5 kept is lost", async batches => {
  const old = fourOf()
  const store = await context()
  let hasLooked = false
  const kept4Ids = new Map<string, boolean>()
  const laundered = new Set<string>()
  for (const batch of batches)
    await Promise.all(batch.map(async op => {
      if (op.kind === "look")
        await store.reminders.read().then(() => hasLooked = true)
      else if (op.kind === "laundry")
        await store.reminders.edit(doc => set(doc, laundry(op.id))).then(() => (hasLooked = true, laundered.add(op.id)))
      else
        await old.edit(doc => op.kind === "four keep" ? set(doc, kept(op.id)) : cancelled(doc, op.id)).then(
          () => kept4Ids.set(op.id, op.kind === "four keep"),
          (error: DOMException) => expect(error.name).toBe("VersionError")
        )
    }))
  await store.reminders.read()
  const { document, version } = stored(CACHE)!
  expect(version).toBe(5)
  for (const id of laundered)
    expect(document.reminders[id]).toEqual(laundry(id))
  // What version 4 last did of each is what's kept, as nothing it did after 5 wrote was taken
  for (const [id, isKept] of kept4Ids)
    expect(Object.hasOwn(document.reminders, id)).toBe(isKept)
  expect(hasLooked || laundered.size === 0).toBe(true)
})

//#endregion
