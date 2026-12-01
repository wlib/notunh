/** @jsxImportSource bruh/browser */

// What each page offers Remind me for, as the one button and sheet take it (src/reminders/ui/Sheet.tsx): the chosen
// itinerary, whatever its shape, or walking the whole way; an event's visit; a class's, every meeting of it by default
// (src/reminders/queue.mts), from its section's page or its instructor's; and a place's, by a time asked in the sheet.
// A visit's needs nothing saved or marked going, and goes by the best way from where you are. And the reminders kept
// on this phone, rows of Yours on the home, each opening its trip again as its notification's tap does, or cancelled
// there

import { type Write, r } from "bruh/reactive"
import { type Itinerary, wayKey } from "../../routing/plan.mts"
import { type Reminder, reminderOf, unplanned } from "../../reminders/reminder.mts"
import { type Resolver, queueOf } from "../../reminders/queue.mts"
import { type Visit, thereBy } from "../../shared/visit.mts"
import { hhmm, localDay, nextAt } from "../../shared/time.mts"
import { cancel, setting, topUp } from "../state/reminders.mts"
import { capture } from "../../shell/usage.tsx"
import { Icon } from "../../shell/ui.tsx"
import { Time } from "./common.tsx"
import { RemindButton } from "../../reminders/ui/Sheet.tsx"
import { targetOf } from "../../reminders/status.mts"
import { DayName, Row } from "./Pages.tsx"
import { currentReminders, open } from "./Reminders.tsx"
import { state } from "../state/map.mts"

/** The reminders kept here, as rows of Yours: each a tap from its trip, in directions, or from being cancelled */
export const Reminders = () =>
  () => currentReminders.value.map(reminder =>
    <Row
      time={<>leave <Time seconds={reminder.start} /></>}
      what={reminder.visit?.occurrence?.title ?? reminder.to.name}
      sub={<><Icon name="bell" /> Reminder{reminder.by !== undefined && <> · there by <Time seconds={reminder.by} /></>}{setting.value.has(reminder.id) && " · set once online"}</>}
      onclick={() => {
        void open(reminder)
        state.go({ kind: "directions" })
        capture("reminder_opened")
      }}
      aside={
        <button type="button" class="clear" aria-label={`Cancel reminder for ${reminder.to.name}`} onclick={() => void cancel(reminder.id)}>
          <Icon name="close" />
        </button>
      }
    />
  )

/** Where a visit is on the map, for a class's queue to keep, as the service worker can't look it up */
const locate = (visit: Visit) =>
  state.placeOfVisit(visit)

/**
 * Tops up every class reminder's queue from the courses as they are now, which a page showing sections calls as it
 * opens, with the courses' resolver: the section's meetings still to come, soonest first, to its last
 */
export const topUpClasses = (resolve: Resolver) =>
  topUp(resolve, locate)

/** The reminder a visit sets, as of now: by the best way from where you are, or till that's known, to be there by its time */
const reminderFor = (visit: Visit, headsUp: number): Reminder | undefined => {
  const to = locate(visit)
  const way = to && state.wayToVisit(visit)
  if (way)
    return reminderOf(state.feed.peek(), way, "", state.now.peek(), { headsUp, by: thereBy(visit) / 1000, visit })
  return to && unplanned("", { ...to, name: "Your location", isYou: true }, { visit, to }, 0, headsUp)
}

/** Remind me for an itinerary chosen, whatever its shape, or for walking the whole way: when to leave for it, by any time asked */
export const RemindTrip = ({ itinerary }: { itinerary: Itinerary }) =>
  <RemindButton
    target={() => targetOf({ way: wayKey(itinerary) })}
    plan={headsUp => r(() => reminderOf(state.feed.value, itinerary, "", state.now.peek(), { headsUp: headsUp.value, by: state.by.value }))}
  />

/** ms ahead a place's time to be there by starts: the next whole hour at least half an hour on */
const byDefault = (now: number) =>
  Math.ceil((now + 30 * 60_000) / 3_600_000) * 3_600_000

/** Remind me for a place, to be there by a time asked in the sheet, the next whole hour to begin with */
export const RemindPlace = ({ name }: { name: string }) => {
  const by = r(byDefault(state.now.peek() * 1000))
  const visit = r((): Visit => ({ destination: { place: name, where: "" }, arriveBy: by.value, offset: 0 }))
  return (
    <RemindButton
      target={() => targetOf({ way: "", visit: visit.value })}
      plan={headsUp => r(() => reminderFor(visit.value, headsUp.value))}
      choices={set => {
        by.value = set?.visit?.arriveBy ?? byDefault(state.now.peek() * 1000)
        const time: HTMLInputElement = <input id="remind-by" type="time" value={hhmm(by.peek())} onchange={() => time.value && (by.value = nextAt(time.value, state.now.peek() * 1000))} />
        return <div class="field"><label for="remind-by">Be at {name} by</label>{time}</div>
      }}
    />
  )
}

/** Remind me for a visit, an event's, with nothing saved or marked going: by the best way from where you are, there at its start */
export const RemindVisit = ({ visit }: { visit: Visit }) =>
  <RemindButton
    target={() => targetOf({ way: "", visit })}
    plan={headsUp => r(() => reminderFor(visit, headsUp.value))}
  />

/** For a class's reminder: every meeting of its section, as by default, or the one shown alone */
const ForMeetings = ({ every, code, day }: { every: Write<boolean>, code: string, day: string }) =>
  <div class="field">
    <span id="for-meetings">For</span>
    <div class="segmented" role="group" aria-labelledby="for-meetings">
      <button type="button" aria-pressed={r(() => every.value ? "true" : "false")} onclick={() => every.value = true}>Every {code} meeting</button>
      <button type="button" aria-pressed={r(() => every.value ? "false" : "true")} onclick={() => every.value = false}><DayName day={day} /> only</button>
    </div>
  </div>

/**
 * Remind me for a class's meeting, by its section's id: every meeting from it on by default, going on to each next as
 * it passes (src/reminders/queue.mts), or that one alone
 */
export const RemindClass = ({ visit, section, code }: { visit: Visit, section: string, code: string }) => {
  const every = r(true)
  return (
    <RemindButton
      target={() => targetOf({ way: "", visit })}
      plan={headsUp => r(() => reminderFor(visit, headsUp.value))}
      queue={reminder => every.value ? queueOf(reminder, section, state.resolveClass(section) ?? [], locate, state.now.peek()) : undefined}
      choices={set => {
        every.value = set ? set.queue !== undefined : true
        return <ForMeetings every={every} code={code} day={localDay(visit.arriveBy)} />
      }}
    />
  )
}
