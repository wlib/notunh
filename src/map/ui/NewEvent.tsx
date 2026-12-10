/** @jsxImportSource bruh/browser */

// Making an event of your own, a page entered from a place, with Where filled, or from the home: what, where, a
// place the map knows, searched as you type, and where exactly in it, a day with a start and an end, picked from chips
// over the native pickers, up to two more times for people to mark (src/social/marks.mts), details, how many spots,
// and whether everyone on campus can find it, which takes a verified UNH email. Posted, it's kept by the Worker and
// opens as its page. Editing one is the same form, filled with the event as it is, its times as its host sees them

import { type Read, type Write, r } from "bruh/reactive"
import { type Pin, MAX_SPOTS, MAX_TIMES, SHORT, LONG, type Time as Window, placeNames } from "../../social/event.mts"
import { isSameTime, isUnset, timesToEdit } from "../../social/marks.mts"
import * as api from "../../social/browser/api.mts"
import { randomBase64Url } from "../../shared/base64url.mts"
import { type Day, HOUR, addDays, atClock, hhmm, localDay } from "../../shared/time.mts"
import { ClockTime } from "../../shell/intl.tsx"
import { capture } from "../../shell/usage.tsx"
import { carried } from "../../shell/lifecycle.mts"
import { state } from "../state/map.mts"
import { DayChips, Head, PickChip, learn, stopAfter } from "./Pages.tsx"
import { verified } from "./You.tsx"

/** How many of the places matching what's typed are offered */
const OFFERED = 6

/** What Where says of words that name nowhere the map knows, which aren't posted */
const NOWHERE = "Nowhere the map knows. Pick one of the places it offers."

/** How near a title's limit the form starts saying how many characters are left */
const NEAR_LIMIT = 20

/** Where's made so far, each with options of its own ids */
let wheres = 0

/**
 * A place the map knows, searched as it's typed, by its name and by what people call it, with the places matching
 * offered under the field, in the form's flow, so they never lie over the next field. A combobox as the home's search
 * is: the arrow keys move through the places, Enter takes the one they're on, or the first, and goes on to the next
 * field, and Escape shuts the list. One tapped is taken; leaving the field takes the first offered, so "mub" is the
 * Memorial Union Building, and words that name nowhere the map knows stay as typed, said to, and aren't posted
 */
const Where = ({ chosen }: { chosen?: string }) => {
  const query = r(chosen ?? "")
  const isOpen = r(false)
  /** The option the arrow keys are on, by its index, or none */
  const active = r(-1)
  /** Whether what's in the field was taken, so leaving it takes nothing more */
  let isSettled = true
  const names = r(() => new Set(placeNames(state.gazetteer.value)))
  // Of the places a pin can be at, as the map's search finds them
  const matching = r(() => state.searchPlaces.value(query.value).map(({ name }) => name).filter(name => names.value.has(name)).slice(0, OFFERED))
  const isNowhere = r(false)
  const list = `where-${++wheres}`
  const note = `${list}-note`
  const optionId = (i: number) => `${list}-${i}`

  /** Takes a place, or else the first offered for what's typed, or else what's typed, as it stands */
  const settle = (name?: string) => {
    const typed = input.value.trim()
    const taken = name ?? (typed ? matching.peek()[0] : undefined) ?? typed
    input.value = query.value = taken
    isOpen.value = false
    isSettled = true
    isNowhere.value = taken !== "" && !names.peek().has(taken)
    input.setCustomValidity(isNowhere.peek() ? NOWHERE : "")
  }

  const input: HTMLInputElement =
    <input
      name="place"
      type="text"
      autocomplete="off"
      autocorrect="off"
      autocapitalize="off"
      spellcheck="false"
      required
      placeholder="A building or a named spot"
      role="combobox"
      aria-autocomplete="list"
      aria-controls={list}
      aria-expanded={r(() => isOpen.value && matching.value.length ? "true" : "false")}
      aria-activedescendant={r(() => isOpen.value && active.value >= 0 && active.value < matching.value.length ? optionId(active.value) : undefined)}
      aria-invalid={r(() => isNowhere.value ? "true" : undefined)}
      aria-describedby={r(() => isNowhere.value ? note : undefined)}
      value={query.peek()}
      onfocus={() => isOpen.value = true}
      onblur={() => isSettled || settle()}
      oninput={() => {
        query.value = input.value
        active.value = -1
        isOpen.value = true
        isSettled = false
      }}
      onkeydown={event => {
        const count = matching.peek().length
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault()
          isOpen.value = true
          // From none, down is the first and up the last
          const isDown = event.key === "ArrowDown"
          const from = active.peek() >= 0 ? active.peek() : isDown ? -1 : 0
          if (count > 0)
            active.value = (from + (isDown ? 1 : count - 1)) % count
        }
        else if (event.key === "Enter") {
          event.preventDefault()
          settle(isOpen.peek() && active.peek() >= 0 ? matching.peek()[active.peek()] : undefined)
          stopAfter(input)?.focus()
        }
        else if (event.key === "Escape" && isOpen.peek()) {
          event.preventDefault()
          event.stopPropagation()
          isOpen.value = false
          active.value = -1
        }
      }}
    />
  return (
    <div class="field where">
      <label>
        <span>Where</span>
        {input}
      </label>
      {() => {
        if (!isOpen.value || !matching.value.length)
          return
        const shown =
          <ul class="suggestions" id={list} role="listbox" aria-label="Places">
            {matching.value.map((name, i) =>
              // Kept from taking focus from the field on mousedown, as WebKit sends no click for a touch whose pointerdown is called off
              <li role="option" id={optionId(i)} aria-selected={r(() => active.value === i ? "true" : "false")} onmousedown={event => event.preventDefault()} onclick={() => { settle(name); input.blur() }}>{name}</li>
            )}
          </ul> as HTMLElement
        // Under a field low in the sheet, the list is past its edge until the sheet is scrolled to it
        requestAnimationFrame(() => shown.scrollIntoView({ block: "nearest" }))
        return shown
      }}
      {() => isNowhere.value && <p class="muted" id={note} role="status">{NOWHERE}</p>}
    </div>
  )
}

/** A time's fields as picked: a day, and a start and an end on its clock, "HH:MM" */
type Picked = { day: Write<Day>, from: Write<string>, to: Write<string> }

const pickedOf = (time: Window): Picked =>
  ({ day: r(localDay(time.start)), from: r(hhmm(time.start)), to: r(hhmm(time.end)) })

const minutesOf = (clock: string) =>
  Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))

const clockAt = (minutes: number) =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`

/**
 * A day, a start and an end, each a chip with its native picker over it: today, tomorrow or another day, and the times
 * on the clock as they read, an end at or before its start saying it's the next day's. Moving the start moves the end
 * with it, keeping how long it is. Hidden, it's disabled, so the form has none of it
 */
const When = ({ hidden, picked: { day, from, to }, label = "When" }: { hidden?: Read<boolean>, picked: Picked, label?: string }) => {
  /** An "HH:MM" on the day picked, as a moment to show */
  const at = (clock: string) =>
    new Date(atClock(day.value, clock))
  return (
    <fieldset class="field when-fields" hidden={hidden} disabled={hidden}>
      <legend>{label}</legend>
      <DayChips day={day} name="day" />
      <div class="chips when-times">
        <PickChip type="time" name="start" label="Start" value={from} onpick={picked => {
          if (!picked)
            return
          const length = (minutesOf(to.peek()) - minutesOf(from.peek()) + 24 * 60) % (24 * 60)
          from.value = picked
          to.value = clockAt(minutesOf(picked) + length)
        }}>
          {() => <ClockTime at={at(from.value)} />}
        </PickChip>
        <span aria-hidden="true">to</span>
        <PickChip type="time" name="end" label="End" value={to} onpick={picked => picked && (to.value = picked)}>
          {() => <ClockTime at={at(to.value)} />}
          {() => minutesOf(to.value) <= minutesOf(from.value) && <small>next day</small>}
        </PickChip>
      </div>
    </fieldset>
  )
}

/** The windows the fields hold, each a day with a start and an end, an end at or before its start the next day's */
const windowsOf = (data: FormData): Window[] => {
  const days = data.getAll("day").map(String)
  const starts = data.getAll("start").map(String)
  const ends = data.getAll("end").map(String)
  return days.flatMap((day, i) => {
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || !/^\d\d:\d\d$/.test(starts[i]) || !/^\d\d:\d\d$/.test(ends[i]))
      return []
    const start = atClock(day, starts[i])
    const end = atClock(day, ends[i])
    return [{ start, end: end > start ? end : atClock(addDays(day, 1), ends[i]) }]
  })
}

/**
 * Why times can't be posted, if they can't: one's over already, but for one the event already had, or two are the
 * same. One under way is posted, as something on now is worth saying
 */
const problemOf = (times: readonly Window[], had: readonly Window[], now: number) =>
  times.some(time => time.end <= now && !had.some(other => isSameTime(time, other))) ? "That's over already. Pick a later time." :
  times.some((time, i) => times.findIndex(other => isSameTime(time, other)) !== i)  ? "Two of the times are the same. Make each different, or remove one." :
                                                                                      undefined

/** A new event, at a place if one's given, or one of yours to edit, as the Worker has it */
export const NewEventView = ({ place, pin }: { place?: string, pin?: Pin }) => {
  const problem = r<string>()
  const isSending = r(false)
  /** The event's id, made here once, so posting it again after a failure is the same event */
  const id = pin?.id ?? randomBase64Url(16)
  const start = Math.ceil(Date.now() / HOUR) * HOUR + HOUR
  /** The times filled in: the event's as its host edits them, or the hour after next */
  const filled = pin ? timesToEdit(pin) : [{ start, end: start + HOUR }]
  /** Each time's fields, the first the event's, and the rest kept while hidden, so one picked stays as another's added */
  const picked = Array.from({ length: MAX_TIMES }, (_, i) => pickedOf(filled[i] ?? filled[0]))
  /** Times beyond the first offered, for people to mark */
  const more = r(filled.length - 1)
  /** Another time, a day after the first as it stands for each before it, at its hours */
  const another = () => {
    const [first] = picked
    const { day, from, to } = picked[more.peek() + 1]
    day.value = addDays(first.day.peek(), more.peek() + 1)
    from.value = first.from.peek()
    to.value = first.to.peek()
    more.value++
  }
  /** How many characters the title has left, which it says near its limit */
  const left = r(SHORT - (pin?.title.length ?? 0))
  const isPublic = r(pin?.visibility === "public")
  const save = pin ? api.editPin : api.makePin

  const form: HTMLFormElement =
    <form class="new-event" onsubmit={event => {
      event.preventDefault()
      const data = new FormData(form)
      const times = windowsOf(data)
      const spots = Number(data.get("spots")) || undefined
      if (!times.length)
        return problem.value = "An event needs a day, a start and an end."
      const refused = problemOf(times, pin ? filled : [], Date.now())
      if (refused)
        return problem.value = refused
      isSending.value = true
      problem.value = undefined
      save({
        id,
        title:       String(data.get("title")),
        description: String(data.get("description")),
        place:       String(data.get("place")),
        where:       String(data.get("where")),
        times,
        spots,
        visibility:  isPublic.peek() ? "public" : "link"
      }).then(
        saved => {
          if ("refused" in saved) {
            problem.value = saved.refused
            isSending.value = false
            return
          }
          capture(pin ? "pin_edited" : "pin_made", { times: times.length, spots: spots !== undefined, public: saved.visibility === "public" })
          learn(id, saved)
          void state.refreshPins()
          // Its page, in the form's place in the history, so Back never returns to a form that would post it again;
          // an edit's is the page it was opened over
          if (pin)
            state.done({ kind: "event", id })
          else
            state.amend({ kind: "event", id })
        },
        (error: Error) => {
          problem.value = error.message
          isSending.value = false
        }
      )
    }}>
      <Head title={pin ? "Edit event" : "New event"} />
      <label class="field"><span>What</span><input name="title" type="text" required maxlength={SHORT} placeholder="Tennis, anyone?" value={pin?.title} oninput={event => left.value = SHORT - (event.currentTarget as HTMLInputElement).value.length} /></label>
      {() => left.value <= NEAR_LIMIT && <p class="muted" aria-live="polite">{`${left.value} of ${SHORT} characters left`}</p>}
      <Where chosen={pin?.place ?? place} />
      <label class="field"><span>Where exactly</span><input name="where" type="text" maxlength={SHORT} placeholder="Court 5, room 164, behind the MUB" value={pin?.where} /></label>
      <When picked={picked[0]} />
      {picked.slice(1).map((times, i) => <When hidden={r(() => more.value <= i)} picked={times} label="Another time" />)}
      <p class="more-times">
        {() => more.value < MAX_TIMES - 1 && <button type="button" class="more" onclick={another}>+ Another time</button>}
        {() => more.value > 0 && <button type="button" class="more" onclick={() => more.value--}>− Remove a time</button>}
      </p>
      {() => more.value > 0 && <p class="muted">{pin && !isUnset(pin) ? "To pick again: people mark the times that work, and you set one; nobody's going until then." : "People mark the times that work, and you set one."}</p>}
      <label class="field"><span>Details</span><textarea name="description" rows={2} maxlength={LONG} placeholder="Any level. I have spare balls.">{pin?.description}</textarea></label>
      <div class="field-row">
        <label class="field"><span>Spots</span><input name="spots" type="number" inputmode="numeric" min="1" max={String(MAX_SPOTS)} placeholder="No limit" value={pin?.spots?.toString()} /></label>
        <div class="field">
          <span>Who can find it</span>
          <div class="segmented" role="group" aria-label="Who can find it">
            <button type="button" aria-pressed={r(() => isPublic.value ? "false" : "true")} onclick={() => isPublic.value = false}>Link only</button>
            <button type="button" aria-pressed={r(() => isPublic.value ? "true" : "false")} disabled={r(() => !verified.value)} title={r(() => verified.value ? undefined : "Takes a verified UNH email, in You")} onclick={() => isPublic.value = true}>Everyone</button>
          </div>
        </div>
      </div>
      {() => problem.value && <p class="notice" role="alert">{problem.value}</p>}
      <button type="submit" class="button primary" disabled={isSending}>{pin ? "Save" : "Post it"}</button>
      {() => !verified.value && <p class="muted">Everyone on campus can find it once your UNH email is verified, in You.</p>}
    </form>

  // What's typed in it is still there after a reload for newer code, each field as if typed again, so the place's
  // suggestions follow it; the times, picked rather than typed, are as the form opens
  const fields = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[type=text], input[type=number], textarea")]
  const typed: Record<string, unknown> = Object(carried(pin ? `edit:${pin.id}` : "new-event", () => Object.fromEntries(fields.map(field => [field.name, field.value]))))
  for (const field of fields) {
    const value = typed[field.name]
    if (typeof value === "string" && value !== field.value) {
      field.value = value
      field.dispatchEvent(new Event("input"))
    }
  }
  return form
}
