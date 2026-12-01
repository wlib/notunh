// How a reminder stands, derived from what the phone keeps each time it's shown and never kept itself: set, as the
// Worker holds its watch and pushes reach this phone; not sent yet, as its set is still to reach the Worker; won't
// arrive, as pushes can't reach this phone, whatever the Worker holds; or refused, in the Worker's words. And what a
// reminder is for, as one key (targetOf), which is how a page finds the reminder it already has: a class's, every
// meeting or one, a visit's, a place's, or a trip's way, so the same thing is never reminded twice

import type { Queue } from "bruh/propose"
import type { Command, Watches } from "./watch.mts"
import type { Kept } from "./reminder.mts"

/** Whether pushes reach this phone now, as src/reminders/browser/push.mts finds: anything but "push" is won't arrive */
export type Reach = "push" | "ask" | "denied" | "install" | "none"

export type Status =
  | { kind: "set" }
  | { kind: "pending" }
  | { kind: "off", reach: Exclude<Reach, "push"> }
  | { kind: "refused", reason: string }

/**
 * What a status is read from: the reminders' document as kept, the watches and their commands, what the Worker may
 * hold of each set unanswered, and each reminder, whose last push shown says the Worker was done with its watch
 */
export type Standing = { queue: Pick<Queue<Watches, Command>, "state" | "pending" | "refused">, held: Record<string, unknown>, reminders: Record<string, { last?: unknown }> }

/**
 * How a kept reminder stands: refused, in the Worker's words, before anything else, as it's what to fix; won't arrive
 * where pushes can't reach the phone, however the Worker holds it; not sent yet while its set is unanswered, or where
 * the Worker holds no watch of it, as after it forgot the device, unless its push has come, after which the Worker
 * drops a watch done with; else set
 */
export const statusOf = ({ queue, held, reminders }: Standing, id: string, reach: Reach): Status => {
  if (Object.hasOwn(queue.refused, id) && queue.refused[id].command.kind === "set")
    return { kind: "refused", reason: queue.refused[id].reason }
  if (reach !== "push")
    return { kind: "off", reach }
  const isTold = Object.hasOwn(reminders, id) && reminders[id].last !== undefined
  if (Object.hasOwn(held, id) || Object.hasOwn(queue.pending, id) || (!Object.hasOwn(queue.state, id) && !isTold))
    return { kind: "pending" }
  return { kind: "set" }
}

/** A class meeting's section, "202610:12496", from its occurrence's id (src/courses/course.mts), or none for anything else */
const sectionOf = (occurrence?: { id: string }) =>
  occurrence?.id.match(/^course:(\d+):(\d+):/)?.slice(1).join(":")

/**
 * What a reminder is for, as one key: a laundry machine's; a class's section, whether it's for every meeting (a queue)
 * or one; a visit's occasion, its place, room and time; a place's, without an occurrence, so a place has one
 * reminder; else its way
 */
export const targetOf = ({ queue, visit, way, laundry }: Pick<Kept, "queue" | "visit" | "way" | "laundry">) => {
  if (laundry)
    return `laundry:${laundry.room}:${laundry.machine}`
  const section = queue?.section ?? sectionOf(visit?.occurrence)
  if (section)
    return `class:${section}`
  if (visit?.occurrence)
    return `visit:${visit.destination.place}|${visit.destination.where}|${visit.arriveBy}`
  if (visit)
    return `place:${visit.destination.place}`
  return `way:${way}`
}

/** The reminder kept for a target, if there's one */
export const reminderFor = <T extends Pick<Kept, "queue" | "visit" | "way">>(kept: Iterable<T>, target: string) =>
  [...kept].find(reminder => targetOf(reminder) === target)
