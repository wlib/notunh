// What the phone keeps of its reminders: this device's id and secret for the Worker, each reminder whole, and the
// watches the Worker decides (worker/reminders.mts): as it last answered them, and the commands it hasn't answered,
// numbered (bruh/propose), each kept with its reminder in one edit, and exchanged with the Worker as a replica of
// them (bruh/replica). One JSON document in Cache Storage (bruh/kept), which pages and the service worker share and
// localStorage isn't, in a cache of its own apart from the app's (src/sw/worker.mts), edited under the one Web Lock
// every version has taken, so two tabs setting their first reminder at once get one device, and a page and a push
// number their commands in turn. A reminder whose set is
// unanswered is setting; what the Worker makes of it is made of the reminder in the very edit that takes its answer
// in, by whoever syncs, a page or the service worker: refused, the reminder is as the Worker still holds it, or gone
// where it holds none. One cancelled is gone from here at once, its cancel still to reach the Worker. What's sent
// twice, or by two contexts at once, is decided once. Where storage fails, as in private browsing or when full,
// nothing here goes on: the document is strict, so every read and edit rejects with nothing changed, as a device
// made in one tab's memory would be another tab's stranger, and commands numbered where only this page could see
// them would be numbered again by the next. What versions before kept, at another entry, is made the document on
// first read, and that entry retired so an older page still open can't write it again

import * as v from "valibot"
import { inCache, kept } from "bruh/kept"
import { type Answer, type Queue, type Sent, propose, proposing, taken, toSend } from "bruh/propose"
import { replica } from "bruh/replica"
import { withOptions } from "bruh/rpc"
import { Kept, watchOf } from "../reminder.mts"
import { type Command, type Subscription, type Watches, commanded } from "../watch.mts"
import { randomBase64Url } from "../../shared/base64url.mts"
import { api } from "#api"

/** The cache the reminders are kept in, which every version's service worker leaves alone */
export const CACHE = "reminders-v1"
/** The entry the document is kept in */
export const ENTRY = "/state.json"
/** The entry versions 3 and before kept everything in, and the lock every version's edits take */
export const OLD = "/reminders.json"
const LOCK = "notunh-reminders"
/** What the old entry starts with once it's retired, which isn't JSON, so an older page's read of it rejects and it writes nothing */
export const RETIRED = `Moved to ${ENTRY}\n`
/**
 * Reminders the phone keeps at once, those whose cancel is still to be told among them: more than the Worker takes
 * of one device (MAX_REMINDERS in worker/reminders.mts), so it's the Worker that says no first, but an end to what a
 * phone long offline can pile up
 */
export const MAX_KEPT = 32
/** ms the Worker may take to answer before it's taken as unreachable */
const ANSWER_MS = 15_000

export const Device = v.object({ id: v.string(), secret: v.string() })
export type Device = v.InferOutput<typeof Device>

/** Everything the phone keeps of its reminders */
export type Reminders = {
  /** Its id and secret, once it has any */
  device?:   Device
  /** The watches as the Worker last answered them, and the commands it hasn't answered, one a reminder */
  queue:     Queue<Watches, Command>
  /** Each reminder whole, as shown, by id */
  reminders: Record<string, Kept>
  /**
   * By each reminder whose set is unanswered, what the Worker may hold of it: the reminder as it last stood with the
   * Worker, and each shown since whose set was replaced unanswered, as the Worker may have taken any of them. A
   * refusal shows again whichever the Worker says it holds
   */
  held:      Record<string, Kept[]>
}

const EMPTY: Reminders = { queue: { state: {}, v: 0, n: 0, pending: {}, refused: {} }, reminders: {}, held: {} }

const without = <T,>(record: Record<string, T>, id: string) =>
  Object.fromEntries(Object.entries(record).filter(([kept]) => kept !== id))

/** Whether two reminders ask the Worker to watch the same thing */
export const isSameWatch = (a: Kept, b: Kept) =>
  JSON.stringify(watchOf(a)) === JSON.stringify(watchOf(b))

//#region The edits, each a pure function of the document

/**
 * A reminder kept as it now is, shown at once, and where its watch changed, proposed to the Worker in the same edit:
 * setting until the Worker answers, with what the Worker holds of it kept beside, which is what was shown before,
 * or what a set still unanswered was to fall back to
 */
export const set = (doc: Reminders, reminder: Kept): Reminders => {
  const was = Object.hasOwn(doc.reminders, reminder.id) ? doc.reminders[reminder.id] : undefined
  const reminders = { ...doc.reminders, [reminder.id]: reminder }
  if (was && isSameWatch(was, reminder))
    return { ...doc, reminders }
  if (!was && !Object.hasOwn(doc.queue.pending, reminder.id) && Object.keys({ ...doc.reminders, ...doc.queue.pending }).length >= MAX_KEPT)
    throw new Error("Too many reminders are kept on this phone")
  return {
    ...doc,
    reminders,
    held:  { ...doc.held, [reminder.id]: [...Object.hasOwn(doc.held, reminder.id) ? doc.held[reminder.id] : [], ...was ? [was] : []] },
    queue: propose(doc.queue, reminder.id, { kind: "set", id: reminder.id, watch: watchOf(reminder) })
  }
}

/** A reminder dropped here, and its cancel proposed in place of anything unanswered of it */
export const cancelled = (doc: Reminders, id: string): Reminders => ({
  ...doc,
  reminders: without(doc.reminders, id),
  held:      without(doc.held, id),
  queue:     propose(doc.queue, id, { kind: "cancel", id })
})

/**
 * The Worker's answer taken in, and what it makes of each set it answers made of the reminder: taken, it's set;
 * refused, the reminder is as the Worker says it holds it, or gone where it holds none, and the reason is kept under
 * its id (`queue.refused`) until it's set again or dismissed. A set replaced by a newer one since isn't answered yet,
 * so a late refusal restores nothing over a newer edit
 */
export const answered = (doc: Reminders, answer: Answer<Watches>): Reminders => {
  const queue = taken(doc.queue, answer)
  if (queue === doc.queue)
    return doc
  const reminders = { ...doc.reminders }
  const held = { ...doc.held }
  for (const [id, candidates] of Object.entries(doc.held)) {
    if (Object.hasOwn(queue.pending, id))
      continue
    delete held[id]
    if (!Object.hasOwn(queue.refused, id))
      continue
    const holds = Object.hasOwn(queue.state, id) ? queue.state[id] : undefined
    const was = holds && candidates.findLast(candidate => JSON.stringify(watchOf(candidate)) === JSON.stringify(holds))
    if (was)
      reminders[id] = was
    else
      delete reminders[id]
  }
  return { ...doc, queue, reminders, held }
}

/**
 * Each watch the Worker says it holds that nothing here shows or has pending cancelled, as one whose reminder a
 * refusal left with nothing to show for it, or one a page of before set
 */
export const reconciled = (doc: Reminders): Reminders =>
  Object.keys(doc.queue.state)
    .filter(id => !Object.hasOwn(doc.reminders, id) && !Object.hasOwn(doc.queue.pending, id))
    .reduce((doc, id) => ({ ...doc, queue: propose(doc.queue, id, { kind: "cancel", id }) }), doc)

/**
 * The document once the Worker has forgotten the device, as pushes no longer reach the phone: every reminder kept as
 * it is, to show as won't arrive, and nothing of the Worker's left, held, pending or refused, as it holds nothing now,
 * its version 0 as no answer of the Worker's ever is, which says so until it next answers (isForgotten)
 */
export const forgotten = (doc: Reminders): Reminders =>
  ({ ...doc, held: {}, queue: { ...doc.queue, state: {}, v: 0, pending: {}, refused: {} } })

/** Whether the Worker forgot the device and hasn't answered since, so it holds none of what's kept */
export const isForgotten = (doc: Reminders) =>
  doc.queue.v === 0 && Object.keys(doc.reminders).length > 0

/**
 * Where the Worker forgot the device (isForgotten), each reminder still ahead at epoch seconds `now`, and not yet
 * told of, that has nothing pending, proposed again, as once pushes reach the phone again. One told of may be one
 * whose watch the Worker was done with. The Worker held nothing of it, so a refusal drops it
 */
export const proposedAgain = (doc: Reminders, now: number): Reminders =>
  !isForgotten(doc) ? doc : Object.values(doc.reminders)
    .filter(reminder => !Object.hasOwn(doc.queue.state, reminder.id) && !Object.hasOwn(doc.queue.pending, reminder.id) && reminder.last === undefined && reminder.start > now)
    .reduce((doc, reminder) => ({
      ...doc,
      held:  { ...doc.held, [reminder.id]: [] },
      queue: propose(doc.queue, reminder.id, { kind: "set", id: reminder.id, watch: watchOf(reminder) })
    }), doc)

/** The document with a refusal read and done with */
export const dismissed = (doc: Reminders, id: string): Reminders =>
  Object.hasOwn(doc.queue.refused, id) ? { ...doc, queue: { ...doc.queue, refused: without(doc.queue.refused, id) } } : doc

//#endregion

//#region The document

/** What versions 3 and 2 kept: the device, and each reminder with where it stood with the Worker */
const Old = v.object({ ...Kept.entries, state: v.picklist(["setting", "set", "cancelling"]) })
const Three = v.object({ version: v.picklist([2, 3]), device: v.optional(Device), reminders: v.array(Old) })
const Other = v.object({ device: v.optional(Device) })

/**
 * What versions 3 and 2 kept, as this version's document: each reminder; a set one's watch as the Worker holds it; a
 * setting one's set proposed, as it may never have reached the Worker; and a cancelling one's cancel proposed. 2's
 * reminders read as 3's without visits or queues. Another's reads as empty, but for the device, which the Worker
 * still knows by its secret. The queue isn't yet told who it is, so the Worker says before it decides anything
 */
export const migrate = (stored: unknown): Reminders => {
  if (!v.is(Three, stored))
    return { ...EMPTY, ...v.is(Other, stored) && stored.device && { device: stored.device } }
  const settled = stored.reminders.filter(({ state }) => state === "set").map(({ state, ...reminder }) => reminder)
  const from: Reminders = {
    ...EMPTY,
    ...stored.device && { device: stored.device },
    queue:     { ...EMPTY.queue, state: Object.fromEntries(settled.map(reminder => [reminder.id, watchOf(reminder)])) },
    reminders: Object.fromEntries(settled.map(reminder => [reminder.id, reminder]))
  }
  return stored.reminders.reduce((doc, { state, ...reminder }) =>
    state === "setting"    ? set(doc, reminder) :
    state === "cancelling" ? cancelled(doc, reminder.id) :
                             doc
  , from)
}

/**
 * The first document, run under the lock: what versions before kept at the old entry, which is retired first,
 * keeping what it held after the mark, so an older page still open can neither write over this version's nor start
 * afresh with a device of its own. Where nothing was kept, or storage can't be read, it's empty
 */
const initial = async (): Promise<Reminders> => {
  try {
    const entry = await caches.has(CACHE) ? await (await (await caches.open(CACHE)).match(OLD))?.text() : undefined
    const text = entry?.startsWith(RETIRED) ? entry.slice(RETIRED.length) : entry ?? "null"
    if (!entry?.startsWith(RETIRED))
      await (await caches.open(CACHE)).put(OLD, new Response(RETIRED + text, { headers: { "content-type": "text/plain" } }))
    return migrate(JSON.parse(text))
  }
  catch {
    return EMPTY
  }
}

/**
 * The document as version 4 kept it, which is version 5's as it is: 5 only lets a reminder be a laundry machine's. It
 * had to be a version of its own, as a version 4 page still open would drop what it doesn't know of a reminder on its
 * next edit; a newer version's document, it reads as nothing to edit (bruh/kept's VersionError). Anything else is none
 */
export const migrate4 = (stored: unknown): Reminders | undefined => {
  const found = Object(stored) as { version?: unknown, document?: Reminders }
  return found.version === 4 && typeof found.document === "object" && found.document !== null ? found.document : undefined
}

/** The reminders as every tab and the service worker have them. Nothing is read until it's used, as a page that never reminds needn't */
export const reminders = kept<Reminders>(inCache({ cache: CACHE, key: ENTRY, lock: LOCK }), { version: 5, initial, migrate: migrate4 })

/** A reminder as kept here now, or "cancelled" where it was cancelled and the Worker's still to hear */
export const reminderOf = async (id: string): Promise<Kept | "cancelled" | undefined> => {
  const { reminders: kept, queue } = await reminders.read()
  return Object.hasOwn(kept, id) ? kept[id] : queue.pending[id]?.command.kind === "cancel" ? "cancelled" : undefined
}

/** This device's id and secret, if it has had any */
export const deviceKept = async () =>
  (await reminders.read()).device

/**
 * What the Worker's cookie keeps, asked once a page however many ask, as everything a page loads may: a device, or
 * none where it answers nothing. Asked again only where the Worker couldn't be reached
 */
let session: Promise<Device | undefined> | undefined

const sessionKept = () =>
  session ??= api.session().then(
    found => found ? { id: found.device, secret: found.secret } : undefined,
    error => {
      session = undefined
      throw error
    }
  )

/** As `recovered`, but rejecting where there's no Worker to ask, which can't say there's no cookie */
export const fromCookie = async () => {
  const found = await sessionKept()
  return found && (await reminders.edit(doc => doc.device ? doc : { ...doc, device: found })).device
}

/**
 * This device's id and secret as the Worker's cookie keeps them (worker/session.mts), taken back where storage lost
 * them; one kept meanwhile, as by another tab or a device made since, stays. The queue here starts over, so the
 * Worker says who it is and where its numbers stand before it decides anything of it. None where there's no cookie,
 * or no Worker to ask
 */
export const recovered = () =>
  fromCookie().catch(() => undefined)

/**
 * This device's id and secret: as kept, else as the Worker's cookie keeps them, else made, the first time any tab
 * asks. One made here is who its queue proposes as from the start, as the Worker can't know of it yet. Where the
 * Worker can't be reached to say whether its cookie keeps one, it rejects, and none is made, as one made then would
 * be a person of its own, and what it sent would leave the devices this one is linked to
 */
export const device = async () => {
  const made = { id: randomBase64Url(16), secret: randomBase64Url(32) }
  return await deviceKept() ?? await fromCookie() ?? (await reminders.edit(doc => doc.device ? doc : { ...doc, device: made, queue: { ...doc.queue, as: made.id } })).device!
}

//#endregion

/**
 * The subscription pushes reach this phone by, sent beside the commands: the last a sync in this context was given,
 * so what's sent again on a retry, or by a sync given none, carries it too
 */
let subscription: Subscription | undefined

/** bruh/propose's policy for the document's queue: whether a command is pending, and how it turned out */
const watching = proposing((watches: Watches, command: Command) => ({ state: commanded(watches, command) }))

/**
 * The watches as a replica of the Worker's: the commands it hasn't answered go up, and the watches as it keeps them
 * come down and are taken in (`answered`), again while the Worker answers something new, as when it first has to say
 * who the queue is, or decides only so many at once. Safe from any context at any time, two at once included: what's
 * sent twice is decided once
 */
const watches = replica<Reminders, Reminders, Sent<Command>, Answer<Watches>>({
  view:      doc => doc,
  isPending: doc => watching.isPending(doc.queue),
  toSend:    doc => toSend(doc.queue),
  taken:     answered,
  outcome:   (before, after) => {
    const outcome = watching.outcome(before.queue, after.queue)
    return now => outcome(now.queue)
  }
}, {
  kept:    reminders,
  timeout: ANSWER_MS,
  send:    async (sent, signal) => {
    await device()
    return withOptions(api, { signal }).reminders(sent, subscription)
  }
})

/**
 * Exchanges with the Worker until it has answered everything pending, or an exchange answers nothing, with the
 * subscription pushes reach this phone by, where this or an earlier sync was given one. Rejects where the Worker
 * can't be reached, or gives no word on what this sync sent, leaving the rest to be sent again; an exchange already
 * under way when it's called is another's
 * @returns the queue as the last answer left it, with why the Worker refused what it refused, by id
 */
export const sync = async (pushedTo?: Subscription) => {
  subscription = pushedTo ?? subscription
  await device()
  const failure = await watches.sync()
  if (failure !== undefined)
    throw failure
  return (await reminders.read()).queue
}
