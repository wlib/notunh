/** @jsxImportSource bruh/browser */

// What an event made here shows wherever its page is, on the map (src/map/ui/Pages.tsx) and at its link (pin.tsx):
// Going, a count of the spots where there are some; the times to pick while its time is unset, each with one mark,
// "this time works for me", or for its host, Set; and its foot, where the host edits or deletes it and anyone else
// reports it

import { type Pin } from "./event.mts"
import { goingWords, isFull } from "./marks.mts"
import * as api from "./browser/api.mts"
import { prepare, support } from "../reminders/browser/push.mts"
import { Count, DayTimeRange } from "../shell/intl.tsx"
import { urlOf } from "../map/link.mts"

/** Why the Worker refused what a person did, which a procedure returns (worker/social.mts) */
export type Refusal = { refused: string }

/** Does something with the pin, for its page to show what comes back, or the Worker's refusal */
export type Act = (f: () => Promise<Pin | Refusal | void>) => () => void

/** Going, as a count, of the spots where there are some, and Full once they're taken */
export const Going = ({ pin, act }: { pin: Pin, act: Act }) =>
  <button type="button" class="button" aria-pressed={pin.isGoing ? "true" : "false"} disabled={isFull(pin) && !pin.isGoing} onclick={act(() => api.setGoing(pin.id, !pin.isGoing))}>
    {goingWords(pin)}
  </button>

/** A time to pick: when, how many it works for, and this device's mark, or for the host, Set */
const TimeRow = ({ pin, i, act }: { pin: Pin, i: number, act: Act }) => {
  const isMarked = pin.marked?.includes(i) ?? false
  const { start, end } = pin.times[i]
  return (
    <li class="time">
      <span class="time-when"><DayTimeRange from={new Date(start)} to={new Date(end)} /></span>
      <span class="muted"><Count value={pin.marks[i]} /> can make it</span>
      {pin.yours
        ? <button type="button" class="button" onclick={act(() => api.setTime(pin.id, i))}>Set</button>
        : <button type="button" class="button mark" aria-pressed={isMarked ? "true" : "false"} onclick={act(() => api.mark(pin.id, i, !isMarked))}>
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
    <h3 class="eyebrow">{pin.yours ? "Set the time" : "Mark the times that work"}</h3>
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
      return "refused" in reported ? reported : onReported(reported.hidden)
    })}>Report</button>
  // Asked over everything, Escape and a tap outside keeping it as Keep does
  const ask: HTMLDialogElement =
    <dialog class="confirm" onclick={event => event.target === ask && ask.close()} onclose={() => ask.returnValue === "delete" && act(async () => await api.deletePin(pin.id) ?? onGone())()}>
      <form method="dialog">
        <p>Delete this event?</p>
        <div class="confirm-actions">
          <button type="submit" value="keep" class="button" autofocus>Keep</button>
          <button type="submit" value="delete" class="button primary">Delete</button>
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
