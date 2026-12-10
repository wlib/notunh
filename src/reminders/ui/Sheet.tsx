/** @jsxImportSource bruh/browser */

// Remind me: one button wherever something can be reminded of, beside Directions, Save and Share, and the one sheet it
// opens. Set, the button says when it pings, pressed, and opens the same sheet to change or cancel it. The sheet says
// the ping time large and what it is, asks only what the kind needs (a class's meetings, a place's time, which the
// page that offers it puts in), then the heads-up, remembered as the last chosen, how this phone stands, and one
// button naming the outcome. Permission is asked by that button alone, straight from its tap, as iOS asks only then.
// Where pushes won't arrive it says why: on iPhone in Safari, the steps to the Home Screen app, the button disabled;
// with notifications off, where to turn them on, and Try again. It's one modal dialog at the screen's foot, mounted
// once by the page (src/map/index.tsx), so a page that renders again under it, as one listing live buses does, leaves
// it open. The map's sheet says on the root how much of the screen the keyboard covers (--keyboard-inset,
// src/map/ui/sheet.mts), which lifts it above the keyboard as it does the sheet

import { type Read, type Write, r } from "bruh/reactive"
import type { BruhChild } from "bruh/browser"
import { HEADS_UP, HEADS_UPS, type Kept, type Queue, type Reminder, firstRide, isTooSoon, pingOf, walkMinutesOf, watchOf } from "../reminder.mts"
import { reminderFor, targetOf } from "../status.mts"
import { randomBase64Url } from "../../shared/base64url.mts"
import { cancel, kept, loadKept, lookAgain, prepare, reachable, ready, remind, statusIn, subscribeAgain, support } from "../../map/state/reminders.mts"
import { remembered } from "../../shell/state.mts"
import { now } from "../../shell/lifecycle.mts"
import { capture } from "../../shell/usage.tsx"
import { ClockTime, Minutes } from "../../shell/intl.tsx"
import { Icon } from "../../shell/ui.tsx"
import { StatusLine, Unreachable, settingsOf } from "./Status.tsx"

const isSupported = support()

/** The heads-up last chosen, which the next reminder starts with, and within which a trip's card says Leave now */
export const lastHeadsUp = remembered("reminder-heads-up", stored => typeof stored === "number" && HEADS_UPS.includes(stored) ? stored : HEADS_UP)

/** What a page offers to be reminded of, which its button and the sheet make a reminder of */
export type Remindable = {
  /** What it's for (targetOf in src/reminders/status.mts), by which the reminder kept for it is found, read where it's tracked */
  target: () => string | undefined
  /** The reminder the sheet's choices make, by the heads-up chosen, as of now, or none while there's none to make */
  plan: (headsUp: Read<number>) => Read<Kept | undefined>
  /** For a class every meeting of: its queue after the reminder's (src/reminders/queue.mts) */
  queue?: (reminder: Reminder) => Queue | undefined
  /** What the sheet asks besides the heads-up, for its kind, made as it opens, given the reminder already set, if any */
  choices?: (set: Kept | undefined) => BruhChild
  /** Pinged at a time rather than before leaving, as laundry is: no heads-up to choose, its own words and action */
  isAt?: { says: (reminder: Kept) => BruhChild, action: string }
}

/** A laundry machine's reminder, as the sheet says it: when it's done, and how long from now */
export const whenDone: NonNullable<Remindable["isAt"]> = {
  says:   reminder => <>When {reminder.laundry?.machine} in {reminder.to.name} is done, about <Minutes value={Math.max(1, Math.round((reminder.start - now.value / 1000) / 60))} /> from now.</>,
  action: "Remind me when done"
}

/** A reminder kept, as the sheet takes it from a list: the same, its heads-up to change, or it to cancel */
export const keptAs = (kept: Kept): Remindable => ({
  target: () => targetOf(kept),
  plan:   headsUp => r(() => kept.laundry ? kept : { ...kept, headsUp: headsUp.value }),
  queue:  () => kept.queue,
  ...kept.laundry && { isAt: whenDone }
})

/** The reminder kept for something offered, if any */
const setFor = (remindable: Remindable) =>
  r(() => {
    const target = remindable.target()
    return target === undefined ? undefined : reminderFor(kept.value.values(), target)
  })

/**
 * What a reminder's ping is, in a line: before leaving for the first bus, which it moves with, or the walk, or the way
 * there as last planned, or, not planned yet, as where you are isn't known, before you're due there
 */
export const Says = ({ reminder }: { reminder: Reminder }) => {
  const ride = firstRide(reminder)
  const headsUp = <Minutes value={Math.round(reminder.headsUp / 60)} />
  const before = <>{headsUp} before you leave</>
  const there = <>, there <ClockTime at={new Date(reminder.end * 1000)} /></>
  return (
    ride                          ? <>{before} for the <ClockTime at={new Date(ride.expected * 1000)} /> {ride.routeName} at {ride.stopName}. Moves if the bus runs late.</> :
    reminder.legs.length          ? <>{before} at <ClockTime at={new Date(reminder.start * 1000)} /> · <Minutes value={walkMinutesOf(reminder)} /> walk to {reminder.to.name}{there}</> :
    reminder.end > reminder.start ? <>{before} at <ClockTime at={new Date(reminder.start * 1000)} /> · about <Minutes value={Math.round((reminder.end - reminder.start) / 60)} /> to {reminder.to.name}{there}</> :
                                    <>{headsUp} before you're due at {reminder.to.name}, at <ClockTime at={new Date(reminder.end * 1000)} /></>
  )
}

/** Whether what's chosen is what's set: the same watch and, for a class, the same meetings */
const isSame = (set: Kept, planned: Reminder, queue: Queue | undefined) =>
  JSON.stringify(watchOf(set)) === JSON.stringify(watchOf(planned)) && (set.queue === undefined) === (queue === undefined)

/** The heads-up's chips: 2, 5 or 10 minutes before leaving */
const HeadsUps = ({ headsUp }: { headsUp: Write<number> }) =>
  <div class="field">
    <span id="heads-up">Heads-up</span>
    <div class="chips" role="group" aria-labelledby="heads-up">
      {HEADS_UPS.map(seconds =>
        <button type="button" class="chip" aria-pressed={r(() => headsUp.value === seconds ? "true" : "false")} onclick={() => headsUp.value = seconds}>
          <Minutes value={seconds / 60} />
        </button>
      )}
    </div>
  </div>

/** What the sheet shows, while it's open */
const shown = r<Remindable>()
let dialog: HTMLDialogElement | undefined

/** Opens the sheet for something offered, or for a reminder kept (keptAs) */
export const openSheet = (remindable: Remindable) => {
  shown.value = remindable
  void lookAgain()
  dialog?.showModal()
}

/** Everything the sheet shows for something offered, made each time it opens, with its own heads-up and what's going on */
const Contents = ({ remindable, set: kept }: { remindable: Remindable, set: Kept | undefined }) => {
  const { plan, queue, choices, isAt } = remindable
  const set = setFor(remindable)
  const headsUp = r(kept && !isAt ? kept.headsUp : lastHeadsUp.peek())
  const planned = plan(headsUp)
  const problem = r<string>()
  const isSetting = r(false)
  const close = () => dialog?.close()

  const setIt = () => {
    const at = ready.peek()
    const reminder = planned.peek()
    if (!at || !reminder || isSetting.peek())
      return
    isSetting.value = true
    problem.value = undefined
    const made = { ...reminder, id: set.peek()?.id ?? randomBase64Url(16) }
    if (!isAt)
      lastHeadsUp.value = headsUp.peek()
    // Straight from the tap, so iOS asks for permission
    remind(at, made, queue?.(made)).then(
      () => {
        capture("reminder_set")
        close()
      },
      (error: Error) => {
        console.warn(error)
        // Subscribing is refused this way when notifications are off for the site
        if (error instanceof DOMException && error.name === "NotAllowedError")
          reachable.value = "denied"
        else
          problem.value = typeof error.cause === "string" ? error.cause : "This phone couldn't keep the reminder."
      }
    ).finally(() => isSetting.value = false)
  }

  /** Whether there's none set and the one to set is too soon to remind of, as the clock ticks */
  const isTooSoonNow = r(() => !isAt && !set.value && planned.value !== undefined && isTooSoon(planned.value, now.value / 1000))

  /** How this phone stands, for the reminder set or one to set: fine, or why it won't arrive and what to do */
  const Standing = () =>
    () => {
      const reach = reachable.value ?? "push"
      const status = set.value && statusIn(set.value.id)
      if (problem.value)
        return <StatusLine isWarned><strong>{problem.value}</strong></StatusLine>
      if (status?.kind === "refused")
        return <StatusLine isWarned><strong>{status.reason}</strong></StatusLine>
      // Come too soon while it's open, as the time to leave neared or the walk there became known, it says why it can't be set
      if (isTooSoonNow.value)
        return <StatusLine isWarned><strong>Too soon for a reminder:</strong> leave at <ClockTime at={new Date(planned.value!.start * 1000)} />.</StatusLine>
      if (reach === "denied")
        return <StatusLine isWarned><strong>Notifications are off for notunh.</strong> Turn them on in {settingsOf()}, then come back.</StatusLine>
      if (reach !== "push" && reach !== "ask")
        return <Unreachable reach={reach} what="it" />
      if (status?.kind === "off")
        return <StatusLine isWarned>
          <strong>Won't arrive:</strong> notifications aren't on for notunh here.{" "}
          <button type="button" class="link" onclick={() => void subscribeAgain(ready.peek()!).catch(() => reachable.value = "denied")}>Turn them on</button>
        </StatusLine>
      if (status?.kind === "pending")
        return <StatusLine isWarned><strong>Not sent yet</strong> · sends when online</StatusLine>
      return <StatusLine>Arrives on this phone, even with notunh closed.</StatusLine>
    }

  /** The one action: set it, at its time, or Try again with notifications off; and for one set, cancelling it */
  const Actions = () =>
    () => {
      const reminder = planned.value
      const reach = reachable.value ?? "push"
      const kept = set.value
      const isChanged = !kept || (reminder !== undefined && !isSame(kept, reminder, queue?.(reminder)))
      const label = isAt ? isAt.action : reminder ? <span>Remind me at <ClockTime at={new Date(pingOf(reminder) * 1000)} /></span> : "Remind me"
      return <>
        {reach === "denied"
          ? <button type="button" class="button primary" disabled={isSetting} onclick={setIt}>Try again</button>
          : isChanged && <button type="button" class="button primary" disabled={r(() => !planned.value || isSetting.value || reach === "install" || isTooSoon(planned.value, now.value / 1000))} onclick={setIt}>{label}</button>}
        {kept && <button type="button" class="button" onclick={() => { void cancel(kept.id); close() }}>Cancel reminder</button>}
      </>
    }

  return <>
    <div class="remind-head">
      <h2 id="remind-title">Remind me</h2>
      <button type="button" class="link" onclick={close}>{r(() => set.value ? "Close" : "Cancel")}</button>
    </div>
    {() => {
      const reminder = planned.value
      return reminder && <div>
        <p class="remind-when"><ClockTime at={new Date((isAt ? reminder.start : pingOf(reminder)) * 1000)} /></p>
        <p class="muted">{isAt ? isAt.says(reminder) : <Says reminder={reminder} />}</p>
      </div>
    }}
    {choices?.(kept)}
    {!isAt && <HeadsUps headsUp={headsUp} />}
    <Standing />
    <div class="remind-actions"><Actions /></div>
  </>
}

/**
 * The one sheet, mounted once by the page: a tap on its dimmed backdrop, Escape, or Cancel closes it. Whatever it
 * shows is made afresh as it opens, so a page rendered again since leaves it be
 */
export const RemindSheet = () => {
  const sheet: HTMLDialogElement =
    <dialog class="remind-sheet" aria-labelledby="remind-title" onclick={(event: MouseEvent) => event.target === sheet && sheet.close()} onclose={() => shown.value = undefined}>
      <div class="remind-sheet-body">
        <span class="remind-grabber" aria-hidden="true" />
        {() => {
          const remindable = shown.value
          return remindable && <Contents remindable={remindable} set={setFor(remindable).peek()} />
        }}
      </div>
    </dialog>
  dialog = sheet
  return sheet
}

/**
 * Remind me, which opens the sheet: offered where pushes can be had, once the Worker's key is known, as where reminders
 * are set up, and not while none is set and it's too soon to remind (isTooSoon), as the card's "Leave now" is it.
 * Set, it says when it pings, pressed
 */
export const RemindButton = (remindable: Remindable) => {
  if (isSupported === "none")
    return null
  // Readied once something's offered, so a map only looked at never asks the Worker
  void prepare()
  void loadKept()
  const set = setFor(remindable)
  const planned = remindable.plan(lastHeadsUp)
  return () => {
    const kept = set.value
    const reminder = planned.value
    if (!ready.value || (!kept && (!reminder || isTooSoon(reminder, now.value / 1000))))
      return null
    return (
      <button type="button" class="button remind-button" aria-pressed={kept ? "true" : "false"} onclick={() => openSheet(remindable)}>
        <Icon name="bell" />
        {kept ? <span><ClockTime at={new Date((remindable.isAt ? kept.start : pingOf(kept)) * 1000)} /> reminder</span> : "Remind me"}
      </button>
    )
  }
}
