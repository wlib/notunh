// Whether a hall is open, from its weekly hours, on Durham's wall clock. No source publishes the hours of breaks,
// finals, or holidays, when a hall may close or keep other hours, so a hall's usual hours are taken to hold only on a
// day it has a menu for, and a day with neither a menu nor one-off hours is one whose hours aren't known

import type { Hours, MenusIndex, Span } from "./menus.mts"
import { addDays, weekday, type Day } from "../shared/time.mts"

/** Minutes in a day, past which a closing time runs into the next */
export const MINUTES_A_DAY = 1440

/** A time on Durham's wall clock: a day, and minutes after its midnight */
export type WallTime = { day: Day, minute: number }

export type Status =
  | { isOpen: true, closes: WallTime }
  | { isOpen: false, opens?: WallTime }

/** Whether a hall has a menu for a day */
export type HasMenu = (day: Day) => boolean

/** The days a hall has a menu for, as the menus' index lists them */
export const menuDays = (index: Pick<MenusIndex, "days">, hall: string): HasMenu =>
  day => index.days[hall]?.[day] !== undefined

/** A day's open spans: its one-off hours if it has them, else its weekday's on a day with a menu, else unknown */
export const spansOn = (hours: Hours, day: Day, hasMenu: HasMenu): Span[] | undefined =>
  hours.special?.[day]?.spans ?? (hasMenu(day) ? hours.week[weekday(day)] : undefined)

/**
 * Open now, and when it closes, or else when it next opens within a week, as far as its hours are known from now on:
 * a closed hall whose next day's hours aren't known says no more than that it's closed, and one whose hours today
 * aren't known, outside a span run on from yesterday, says nothing at all
 */
export const status = (hours: Hours, now: WallTime, hasMenu: HasMenu): Status | undefined => {
  // Every span from yesterday, which can run past midnight, to a week out or the first day whose hours aren't known,
  // in minutes from today's midnight, with spans that touch joined, so a hall open past midnight into the next day's
  // hours closes when it really does
  const spans: Span[] = []
  let knownUntil = 8 * MINUTES_A_DAY
  for (let offset = -1; offset <= 7; offset++) {
    const day = spansOn(hours, addDays(now.day, offset), hasMenu)
    if (!day && offset >= 0) {
      knownUntil = offset * MINUTES_A_DAY
      break
    }
    for (const [open, close] of (day ?? []).toSorted((a, b) => a[0] - b[0])) {
      const last = spans.at(-1)
      if (last && open + offset * MINUTES_A_DAY <= last[1])
        last[1] = Math.max(last[1], close + offset * MINUTES_A_DAY)
      else
        spans.push([open + offset * MINUTES_A_DAY, close + offset * MINUTES_A_DAY])
    }
  }

  const at = (minutes: number): WallTime =>
    ({ day: addDays(now.day, Math.floor(minutes / MINUTES_A_DAY)), minute: ((minutes % MINUTES_A_DAY) + MINUTES_A_DAY) % MINUTES_A_DAY })

  const current = spans.find(([open, close]) => open <= now.minute && now.minute < close)
  if (current)
    return { isOpen: true, closes: at(current[1]) }
  if (now.minute >= knownUntil)
    return undefined
  const next = spans.find(([open]) => open > now.minute)
  return next ? { isOpen: false, opens: at(next[0]) } : { isOpen: false }
}

/** A wall time as a Date to format in UTC, the way days are, so Durham's clock changes can't move it */
export const wallDate = ({ day, minute }: WallTime) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + minute * 60_000)
