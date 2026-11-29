// What pages and the service worker both do to the reminders kept (store.mts), each one edit of what's kept at that
// moment, its watch proposed with it for the Worker (`sync` after): a class reminder moved on to its next visit
// (src/reminders/queue.mts) as a push of it comes or it's done with, and a push kept as the last shown of its reminder

import type { Wake } from "../watch.mts"
import { movedOn } from "../queue.mts"
import { type Reminders, reminders, set } from "./store.mts"

/** A class reminder moved on from the visit it's for, as of epoch seconds `now`, unless it's cancelled or stays where it is */
const moved = (doc: Reminders, id: string, now: number, wake?: Wake): Reminders => {
  const was = Object.hasOwn(doc.reminders, id) ? doc.reminders[id] : undefined
  const next = was && movedOn(was, now, wake)
  return next && next !== was ? set(doc, next) : doc
}

/**
 * Moves a class reminder on from the visit it's for, as of epoch seconds `now`, once a push of it came (`wake`) or
 * it's done with, its next visit under the same id
 */
export const moveOn = (id: string, now: number, wake?: Wake) =>
  reminders.edit(doc => moved(doc, id, now, wake))

/**
 * Keeps a push as the last shown of its reminder, unless it's older than the last, or of a visit a class reminder's
 * gone on from, and moves a class reminder on from it, in one edit
 */
export const pushed = (wake: Wake, now: number) =>
  reminders.edit(doc => {
    const was = Object.hasOwn(doc.reminders, wake.reminder) ? doc.reminders[wake.reminder] : undefined
    if (!was)
      return doc
    const isGoneBy = was.queue && wake.at <= was.queue.since
    const isOlder = was.last && wake.at < was.last.at
    const shown = isGoneBy || isOlder ? doc : { ...doc, reminders: { ...doc.reminders, [was.id]: { ...was, last: wake } } }
    return moved(shown, wake.reminder, now, wake)
  })
