/** @jsxImportSource bruh/browser */

import { r } from "bruh/reactive"
import type { Assessment, Machine } from "../infer.mts"
import { roomName } from "../rooms.mts"
import { laundryOf } from "../../reminders/reminder.mts"
import { targetOf } from "../../reminders/status.mts"
import { RemindButton, whenDone } from "../../reminders/ui/Sheet.tsx"
import { ClockTime, Minutes } from "../../shell/intl.tsx"
import { Number } from "./common.tsx"

const STATE_WORDS = { free: "Free", done: "Done", out: "Out" }

/** Whole minutes until a time, at least one */
export const minutesUntil = (at: number, now: number) =>
  Math.max(1, Math.ceil((at - now) / 60_000))

/** A machine as a reminder names it, "Washer 4" */
const nameOf = ({ kind, number }: Machine) =>
  `${kind[0].toUpperCase()}${kind.slice(1)} ${number}`

/**
 * Remind me when a running machine is done, by the one sheet (src/reminders/ui/Sheet.tsx): at its done time, worded
 * with its name and room. The room's place on the map isn't kept, as a machine's reminder is never planned
 */
const RemindDone = ({ machine, readyAt }: { machine: Machine, readyAt: number }) => {
  const laundry = { room: machine.room, machine: nameOf(machine) }
  return (
    <RemindButton
      target={() => targetOf({ way: "", laundry })}
      plan={() => r(() => laundryOf("", { lat: 0, lon: 0, name: roomName(machine.room) }, laundry, Math.round(readyAt / 1000)))}
      isAt={whenDone}
    />
  )
}

/**
 * A machine's number, what it's doing, and why we think so when it isn't straight from the machine: a running one
 * counts down to its finish time, with a ~ when the countdown is ours, and offers to remind you when it's done. When
 * none of its kind is free, a bar as long as its wait next to the longest, so the tiles read as a queue
 */
export const MachineTile = ({ machine, assessment, now, share }: { machine: Machine, assessment: Assessment, now: number, share?: number }) => {
  const { state, basis, readyAt, note } = assessment
  return (
    <li class="machine" data-state={state}>
      <Number machine={machine} />
      <strong>{state === "running" ? <>{basis === "reported" ? "" : "~"}<Minutes value={minutesUntil(readyAt!, now)} /></> : STATE_WORDS[state]}</strong>
      <span class="machine-note">
        {state === "running" && <>until {basis === "reported" ? "" : "~"}<ClockTime at={new Date(readyAt!)} /></>}
        {state === "running" && note && " · "}
        {note}
      </span>
      {state === "running" && basis !== "stale" && readyAt !== undefined && <RemindDone machine={machine} readyAt={readyAt} />}
      {share !== undefined && <span class="wait" style={`--share: ${share}`} aria-hidden="true" />}
    </li>
  )
}
