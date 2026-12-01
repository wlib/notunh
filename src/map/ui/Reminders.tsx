/** @jsxImportSource bruh/browser */

// Everything this phone reminds you of, in one place: You's Reminders, how this phone stands for them first, then
// each reminder kept, soonest first, at the time it pings, with what it's for and how it stands, a tap from its sheet
// and ✕ from cancelled; then Asks, the events whose times you marked, which ask "Going?" once their host sets one.
// And on the home: today's in Today at the time each pings, and the next to ping within 12 hours as a strip in the
// poster's blue, as it's yours next, which opens You

import { r } from "bruh/reactive"
import type { BruhChild } from "bruh/browser"
import { type Kept, firstRide, isCurrent, pingOf, walkOf } from "../../reminders/reminder.mts"
import { targetOf } from "../../reminders/status.mts"
import { type Pin } from "../../social/event.mts"
import * as social from "../../social/browser/api.mts"
import { localDay } from "../../shared/time.mts"
import { cancel, kept, loadKept, prepare, reachable, ready, statusIn, subscribeAgain } from "../state/reminders.mts"
import { StatusLine, StatusText, Unreachable } from "../../reminders/ui/Status.tsx"
import { keptAs, openSheet } from "../../reminders/ui/Sheet.tsx"
import { ClockTime, Count, Counted, Minutes } from "../../shell/intl.tsx"
import { Icon } from "../../shell/ui.tsx"
import { capture } from "../../shell/usage.tsx"
import { state } from "../state/map.mts"
import { nowMs } from "./common.tsx"
import { DayName, Row } from "./Pages.tsx"

/** Brings a reminder's trip back, as a notification's tap does: from where you are if it was, by its time, its way chosen */
export const open = async (reminder: Kept) => {
  if (reminder.from.isYou)
    state.fromYou()
  else
    state.from.value = reminder.from
  state.by.value = reminder.by
  await state.directTo(reminder.to)
  state.selected.value = reminder.way
}

/** The reminders kept here whose trips are still to come, soonest pinged first */
export const currentReminders = r(() => [...kept.value.values()].filter(reminder => isCurrent(reminder, state.now.value)).sort((a, b) => pingOf(a) - pingOf(b)))

/** What a reminder is for, as its row names it: a class by its course, an event by its title, else where it goes */
export const whatOf = (reminder: Kept) => {
  const title = reminder.visit?.occurrence?.title
  return !title ? reminder.to.name : targetOf(reminder).startsWith("class:") ? title.split(" · ")[0] : title
}

/** Where a visit is, its building and room, as a row says it */
const placeOf = ({ visit, to }: Kept) =>
  visit ? [visit.destination.place, visit.destination.where].filter(Boolean).join(" ") : to.name

/** How a reminder gets there, in brief: every meeting of a class, the first bus and its stop, or the walk */
export const howOf = (reminder: Kept): BruhChild => {
  const ride = firstRide(reminder)
  return (
    reminder.queue       ? <>Every meeting · {placeOf(reminder)}</> :
    ride                 ? <><ClockTime at={new Date(ride.expected * 1000)} /> {ride.routeName} · {ride.stopName}</> :
    reminder.legs.length ? <><Minutes value={Math.max(1, Math.round(walkOf(reminder) / 60))} /> walk · {placeOf(reminder)}</> :
                           placeOf(reminder)
  )
}

/** When a reminder pings: its time, with its day under it */
const Pinged = ({ reminder }: { reminder: Kept }) => {
  const at = pingOf(reminder) * 1000
  return <><ClockTime at={new Date(at)} /><small><DayName day={localDay(at)} /></small></>
}

/**
 * A reminder as a row: when it pings, what it's for, and how it gets there or why it won't, a tap from its sheet, and
 * ✕; on the home, at its time today, said to be a reminder, with when it gets there
 */
export const ReminderRow = ({ reminder, isToday }: { reminder: Kept, isToday?: boolean }) =>
  <Row
    class="reminder"
    time={isToday ? <ClockTime at={new Date(pingOf(reminder) * 1000)} /> : <Pinged reminder={reminder} />}
    what={`Leave for ${whatOf(reminder)}`}
    sub={r(() => {
      const status = statusIn(reminder.id)
      return (
        status.kind !== "set" ? <StatusText status={status} /> :
        isToday               ? <><Icon name="bell" /> Reminder · there <ClockTime at={new Date(reminder.end * 1000)} /></> :
                                howOf(reminder)
      )
    })}
    onclick={() => {
      openSheet(keptAs(reminder))
      capture("reminder_opened")
    }}
    aside={
      <button type="button" class="clear" aria-label={`Cancel reminder for ${whatOf(reminder)}`} onclick={() => void cancel(reminder.id)}>
        <Icon name="close" />
      </button>
    }
  />

/**
 * How this phone stands for reminders, once, over them: getting them, or why not and the fix, with a tap to turn
 * them on again where notifications are allowed and only the subscription's gone
 */
const ThisPhone = ({ any }: { any: boolean }) =>
  () => {
    const reach = reachable.value
    if (reach === undefined)
      return null
    if (reach === "push")
      return any && <StatusLine>This phone gets reminders.</StatusLine>
    if (reach === "ask")
      return any && ready.value && <StatusLine isWarned>
        <strong>Notifications aren't on for notunh here,</strong> so these won't arrive.{" "}
        <button type="button" class="link" onclick={() => void subscribeAgain(ready.peek()!).catch(() => reachable.value = "denied")}>Turn them on</button>
      </StatusLine>
    return <Unreachable reach={reach} />
  }

/** You's reminders: how this phone stands, then each kept, soonest first, or how to set one */
export const YourReminders = () => {
  void prepare()
  void loadKept()
  return (
    <section class="you-section reminders">
      <h2 class="eyebrow">Reminders</h2>
      {r(() => <ThisPhone any={currentReminders.value.length > 0} />)}
      {r(() => currentReminders.value.length
        ? <ul class="rows" aria-label="Reminders">{currentReminders.value.map(reminder => <ReminderRow reminder={reminder} />)}</ul>
        : <p class="muted">None set. Remind me is on trips, classes, events and places.</p>
      )}
    </section>
  )
}

/** An event whose times you marked, as a row: what, how many you marked, a tap from its page */
const AskRow = ({ pin }: { pin: Pin }) =>
  <Row
    time="When set"
    what={pin.title}
    sub={<>You marked <Counted value={pin.marked?.length ?? 0} one="time" other="times" /> · asks "Going?"</>}
    onclick={() => state.go({ kind: "event", id: pin.id })}
  />

/** You's asks: the events whose times you marked, which ask "Going?" once their host sets one, as the Worker has them */
export const Asks = () => {
  const asks = r<Pin[]>([])
  social.asks().then(found => asks.value = found.filter(pin => pin.end > nowMs()), () => {})
  return r(() => asks.value.length > 0 && <section class="you-section asks">
    <h2 class="eyebrow">Asks</h2>
    <ul class="rows" aria-label="Asks">{asks.value.map(pin => <AskRow pin={pin} />)}</ul>
  </section>)
}

/** Today's reminders still to come, each a row of Today at the time it pings */
export const todayReminders = () =>
  currentReminders.value
    .filter(reminder => localDay(pingOf(reminder) * 1000) === localDay(nowMs()))
    .map(reminder => ({ start: pingOf(reminder) * 1000, row: <ReminderRow reminder={reminder} isToday /> as BruhChild }))

/** s ahead a reminder still to ping makes the home's strip */
const STRIP_AHEAD = 12 * 3600

/** The next reminder to ping within 12 hours, under the search in the poster's blue, and how many more there are, which opens You */
export const ReminderStrip = () =>
  r(() => {
    const now = state.now.value
    const [next, ...more] = currentReminders.value.filter(reminder => pingOf(reminder) > now)
    return next && pingOf(next) - now <= STRIP_AHEAD &&
      <button type="button" class="poster reminder-strip" onclick={() => state.go({ kind: "you" })}>
        <Icon name="bell" />
        <span class="truncate"><strong><ClockTime at={new Date(pingOf(next) * 1000)} /></strong> leave for {whatOf(next)}</span>
        <span class="strip-more">{more.length > 0 && <><Count value={more.length} /> more </>}›</span>
      </button>
  })
