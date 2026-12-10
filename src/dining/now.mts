// What dining is doing now, as the map's home says it in Today, in Campus and in its search (src/map/ui/Campus.tsx):
// the halls open, those about to, and the next to open where none is. From each hall's standing alone (hours.mts),
// worked out for the same minute, so it holds for any clock. The menus carry no meal times, nor does any page of UNH
// Dining's, so a hall's standing is its hours, and the meal it's serving is the one its clock hour is for, or, closed
// till another day, the first it serves then

import { type Status, type WallTime, wallDate } from "./hours.mts"
import { MEALS } from "./menus.mts"
import type { Day } from "../shared/time.mts"

/** Minutes before a hall opens that it counts as about to, which Today shows it for */
export const SOON_MINUTES = 60

/** A hall with how it stands, where its hours are known */
type Standing = { standing?: Status }

/** A hall open now */
export type Open<H extends Standing> = H & { standing: Extract<Status, { isOpen: true }> }

export type DiningNow<H extends Standing> = {
  /** The halls open now, in their own order */
  open:    Open<H>[],
  /** The halls open now or opening within the hour, in their own order, which Today shows */
  serving: H[],
  /** The closed hall that opens soonest, and when, within the week its hours reach */
  next?:   { hall: H, opens: WallTime }
}

/** Minutes from one wall time to another */
export const minutesBetween = (from: WallTime, to: WallTime) =>
  (wallDate(to).getTime() - wallDate(from).getTime()) / 60_000

const isOpen = <H extends Standing,>(hall: H): hall is Open<H> =>
  hall.standing?.isOpen === true

const opensOf = ({ standing }: Standing) =>
  standing && !standing.isOpen ? standing.opens : undefined

/** What dining is doing at a minute, from each hall's standing then */
export const diningNow = <H extends Standing,>(halls: H[], now: WallTime): DiningNow<H> => {
  const isSoon = (hall: H) => {
    const opens = opensOf(hall)
    return opens !== undefined && minutesBetween(now, opens) <= SOON_MINUTES
  }
  const next = halls
    .flatMap(hall => {
      const opens = opensOf(hall)
      return opens ? [{ hall, opens }] : []
    })
    .reduce<DiningNow<H>["next"]>((soonest, hall) => !soonest || minutesBetween(hall.opens, soonest.opens) > 0 ? hall : soonest, undefined)
  return {
    open:    halls.filter(isOpen),
    serving: halls.filter(hall => isOpen(hall) || isSoon(hall)),
    ...next && { next }
  }
}

/** The meal a clock hour is for, by which a page opens on the meal being served */
export const mealAt = (hour: number) =>
  hour < 10 ? "breakfast" : hour < 15 ? "lunch" : "dinner"

/**
 * The day whose menu a hall serves from now or next, and the meal of it: while it's open, or where its hours aren't
 * known, today's, for the clock's hour; closed till later today, the one its opening's hour is for; and closed till
 * another day, that day's first, the one it opens with, which no meal names here
 */
export const mealTime = (standing: Status | undefined, now: WallTime): { day: Day, meal?: string } => {
  const opens = opensOf({ standing })
  return (
    !opens                ? { day: now.day, meal: mealAt(Math.floor(now.minute / 60)) } :
    opens.day === now.day ? { day: now.day, meal: mealAt(Math.floor(opens.minute / 60)) } :
                            { day: opens.day }
  )
}

/**
 * Of a day's meals, the one to show for a meal wanted: that meal, or brunch for breakfast or lunch, or else the
 * latest served before it, or the first; and with none wanted, the first
 */
export const mealFor = <M extends { meal: string },>(meals: M[], wanted?: string): M | undefined => {
  const rank = (meal: string) =>
    MEALS.includes(meal) ? MEALS.indexOf(meal) : MEALS.length
  return wanted === undefined ? meals[0] : (
    meals.find(({ meal }) => meal === wanted) ??
    meals.find(({ meal }) => meal === "brunch" && ["breakfast", "lunch"].includes(wanted)) ??
    meals.findLast(({ meal }) => rank(meal) < rank(wanted)) ??
    meals[0]
  )
}
