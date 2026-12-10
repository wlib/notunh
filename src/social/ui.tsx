/** @jsxImportSource bruh/browser */

// What an event made here shows wherever its page is, on the map (src/map/ui/Pages.tsx) and at its link (pin.tsx):
// Going, a count of the spots where there are some; the times to pick while its time is unset, each with one mark,
// "this time works for me", or for its host, Set; and its foot, where the host edits or deletes it and anyone else
// reports it. Going and a mark show as tapped at once, while the Worker's asked, and go back if it refuses or fails.
// Each page reads its pin as `following` does: as it opens, on coming back to it, and while a read fails, until one
// answers

import { type Read, own, r, watch } from "bruh/reactive"
import { every, whileOnline } from "bruh/time"
import { type Pin } from "./event.mts"
import { goingWords, isFull, isUnset } from "./marks.mts"
import { askOf } from "./ask.mts"
import * as api from "./browser/api.mts"
import { prepare, support } from "../reminders/browser/push.mts"
import { Count, Counted, DayTimeRange } from "../shell/intl.tsx"
import { inView } from "../shell/observed.mts"
import { urlOf } from "../map/link.mts"

/** Why the Worker refused what a person did, which a procedure returns (worker/social.mts) */
export type Refusal = { refused: string }

/**
 * Does something with the pin, for its page to show what comes back, or the Worker's refusal: with the pin as it will
 * be, shown meanwhile, where that's known
 */
export type Act = (f: () => Promise<Pin | Refusal | void>, meanwhile?: Pin) => () => void

/** What the Worker says when the event it was asked of is gone, by its host or by the hour */
export const GONE = "No such event"

/** ms between reads of a pin while they fail */
const RETRY_MS = 10_000

/**
 * A pin's page's reads of it: now, again each time the page comes back into view, as others mark, go, and edit
 * meanwhile, and every RETRY_MS while one fails, online, until one answers. Each answer is told, a pin or none for one
 * gone, and each failure. Ends with the scope it's made in. Gives the read, to ask again
 */
export const following = (id: string, told: (pin: Pin | undefined) => void, failed: (error: Error) => void) => {
  const isFailing = r(false)
  const read = () =>
    void api.pin(id).then(
      pin => {
        isFailing.value = false
        told(pin)
      },
      (error: Error) => {
        isFailing.value = true
        failed(error)
      }
    )
  read()
  watch([isFailing], () => isFailing.value ? inView(whileOnline(every(RETRY_MS)))(read) : undefined)
  // A cadence with no pulses of its own, so the one read is `inView`'s, on coming back
  own(inView(() => () => {})(read))
  return read
}

/**
 * A page's Act and whether it's acting: what's tapped is asked in turn, each once the one before is answered, so taps
 * made meanwhile end as the last one meant, the pin shown as each will leave it. What the last answers is shown; a
 * refusal or a failure puts the pin back as it was before the first, says why, and reads it again, as others changed
 * it since; refused as gone, it's gone. `done` follows each answer
 */
export const acting = ({ shown, show, told, gone, say, read, done }: {
  shown: () => Pin | null | undefined, show: (pin: Pin | null | undefined) => void, told: (pin: Pin) => void,
  gone: () => void, say: (words: string | undefined) => void, read?: () => void, done?: () => void
}) => {
  const isActing = r(false)
  let pending = 0
  let settled: Pin | null | undefined
  let queue: Promise<unknown> = Promise.resolve()
  const act: Act = (f, meanwhile) => () => {
    say(undefined)
    if (pending++ === 0) {
      settled = shown()
      isActing.value = true
    }
    if (meanwhile)
      show(meanwhile)
    queue = queue.then(f).then(
      result => {
        if (result && "refused" in result) {
          if (result.refused === GONE)
            return gone()
          show(settled)
          say(result.refused)
          read?.()
        }
        else if (result && pending === 1)
          told(result)
        done?.()
      },
      (error: Error) => {
        show(settled)
        say(error.message)
        read?.()
      }
    ).finally(() => {
      if (--pending === 0)
        isActing.value = false
    })
  }
  return { act, isActing }
}

/** A pin as it will be once this device is going, or isn't */
const goingAs = (pin: Pin, isGoing: boolean): Pin =>
  ({ ...pin, isGoing, going: pin.going + (isGoing ? 1 : 0) - (pin.isGoing ? 1 : 0) })

/** A pin as it will be once this device marks a time, or doesn't */
const markedAs = (pin: Pin, time: number, isMarked: boolean): Pin => ({
  ...pin,
  marked: isMarked ? [...pin.marked ?? [], time].sort((a, b) => a - b) : pin.marked?.filter(other => other !== time),
  marks:  pin.marks.map((count, i) => i === time ? count + (isMarked ? 1 : -1) : count)
})

/**
 * Going, as a count, of the spots where there are some, and Full once they're taken; busy while what was tapped is
 * still asked, as it shows meanwhile
 */
export const Going = ({ pin, act, isActing }: { pin: Pin, act: Act, isActing: Read<boolean> }) =>
  <button type="button" class="button" aria-pressed={pin.isGoing ? "true" : "false"} aria-busy={r(() => isActing.value ? "true" : undefined)} disabled={isFull(pin) && !pin.isGoing} onclick={act(() => api.setGoing(pin.id, !pin.isGoing), goingAs(pin, !pin.isGoing))}>
    {goingWords(pin)}
  </button>

/** Whether this device marked the time its host set, and so is asked "Going?", while there's a spot it can take */
const isAsked = (pin: Pin) =>
  !isUnset(pin) && !pin.isGoing && pin.chosen !== undefined && (pin.marked?.includes(pin.chosen) ?? false) && !isFull(pin)

/** The question a time set asks whoever marked it, "Set for Wed 7:00 PM · Going?", while it's theirs to answer */
export const Asked = ({ pin }: { pin: Pin }) =>
  isAsked(pin) && <p class="ask" role="status">{askOf(pin).title}</p>

/** A time to pick: when, how many it works for, and this device's mark, or for the host, Set, each named with its time */
const TimeRow = ({ pin, i, act }: { pin: Pin, i: number, act: Act }) => {
  const isMarked = pin.marked?.includes(i) ?? false
  const { start, end } = pin.times[i]
  const id = `time-${pin.id}-${i}`
  const button = `${id}-button`
  return (
    <li class="time">
      <span class="time-when" id={id}><DayTimeRange from={new Date(start)} to={new Date(end)} /></span>
      <span class="muted"><Count value={pin.marks[i]} /> can make it</span>
      {pin.yours
        ? <button type="button" class="button" id={button} aria-labelledby={`${button} ${id}`} onclick={act(() => api.setTime(pin.id, i))}>Set</button>
        : <button type="button" class="button mark" id={button} aria-labelledby={`${button} ${id}`} aria-pressed={isMarked ? "true" : "false"} onclick={act(() => api.mark(pin.id, i, !isMarked), markedAs(pin, i, !isMarked))}>
            {isMarked ? "Works for me" : "Mark"}
          </button>}
    </li>
  )
}

/**
 * The times to pick from, while the event's time is unset: one mark each, readied to subscribe straight from its tap
 * (src/reminders/browser/push.mts), which the line under them says first asks to notify you, or where pushes can't
 * be had here, that you won't be asked; or Set for the host
 */
export const Times = ({ pin, act }: { pin: Pin, act: Act }) => {
  const canAsk = support() === "push" && window.Notification.permission !== "denied"
  if (!pin.yours && canAsk)
    void prepare()
  return <section class="times">
    <h2 class="eyebrow">{pin.yours ? "Set the time" : "Mark the times that work"}</h2>
    <ul>
      {pin.times.map((_, i) => <TimeRow pin={pin} i={i} act={act} />)}
    </ul>
    <p class="muted">{
      pin.yours ? "Whoever marked the time you set is asked if they're going." :
      canAsk    ? "Marking asks to notify you when the host sets a time." :
                  "The host sets one. You won't be asked here if you're going."
    }</p>
  </section>
}

/**
 * Quiet links in the page's foot: for the host, Edit, which is the map's page for it, opened in place where the page
 * is the map's, and Delete, done once they've said so again; for anyone else, Report
 */
export const Moderate = ({ pin, act, onEdit, onGone, onReported }: { pin: Pin, act: Act, onEdit?: () => void, onGone: () => void, onReported: (hidden: boolean) => void }) => {
  if (!pin.yours)
    return <button type="button" class="link" onclick={act(async () => {
      const reported = await api.report(pin.id)
      if ("refused" in reported)
        return reported
      onReported(reported.hidden)
    })}>Report</button>
  // Asked over everything, named by its question, Escape and a tap outside keeping it as Keep does. Those going aren't
  // told, which it says
  const question = `delete-${pin.id}`
  const ask: HTMLDialogElement =
    <dialog class="confirm" aria-labelledby={question} onclick={event => event.target === ask && ask.close()} onclose={() => ask.returnValue === "delete" && act(async () => {
      const refusal = await api.deletePin(pin.id)
      if (refusal)
        return refusal
      onGone()
    })()}>
      <form method="dialog">
        <p id={question}>Delete this event?</p>
        {pin.going > 0 && <p class="muted"><Counted value={pin.going} one="person is going" other="people are going" />, and won't be told.</p>}
        <div class="confirm-actions">
          <button type="submit" value="keep" class="button" autofocus>Keep</button>
          <button type="submit" value="delete" class="button danger">Delete</button>
        </div>
      </form>
    </dialog>
  return (
    <>
      <a class="link" href={urlOf({ kind: "edit", id: pin.id })} onclick={onEdit && ((event: MouseEvent) => { event.preventDefault(); onEdit() })}>Edit</a>
      {" · "}
      <button type="button" class="link" onclick={() => { ask.returnValue = ""; ask.showModal() }}>Delete</button>
      {ask}
    </>
  )
}

/** What Share says it did: the story image is shared or saved, and the link copied for a Link sticker */
export const SHARED = { shared: "Link copied. In Instagram, add a Link sticker and paste.", downloaded: "Image saved and link copied. In Instagram, add a Link sticker and paste." }
