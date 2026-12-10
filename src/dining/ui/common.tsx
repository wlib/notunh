/** @jsxImportSource bruh/browser */

// Words for days, meals, and a hall's times, which the dining page and the map's dining rows and pages say alike

import { today } from "../../shell/lifecycle.mts"
import { addDays, daysBetween, type Day as CalendarDay } from "../../shared/time.mts"
import { ClockTime, Day, relativeDay } from "../../shell/intl.tsx"
import { wallDate, type WallTime } from "../hours.mts"

/** Days ahead within which a weekday alone says which day it is */
const WEEK = 7

/** "Today", "Tomorrow", or the weekday */
export const DayName = ({ of }: { of: CalendarDay }) =>
  of === today.value             ? relativeDay(0) :
  of === addDays(today.value, 1) ? relativeDay(1) :
                                   <Day of={of} weekday="short" />

/** As DayName says it within the week, and past it with its date, so next week's day can't pass for this week's */
export const DayOrDate = ({ of }: { of: CalendarDay }) =>
  daysBetween(today.value, of) < WEEK
    ? <DayName of={of} />
    : <Day of={of} weekday="short" month="short" day="numeric" />

export const mealName = (meal: string) =>
  meal[0].toUpperCase() + meal.slice(1)

/** A time on Durham's wall clock, like "7:15 AM" */
export const WallClock = ({ at }: { at: WallTime }) =>
  <ClockTime at={wallDate(at)} timeZone="UTC" />

/** When a closed hall opens, from a day: "5:00 PM" that day, "tomorrow 8:00 AM", or "Mon 7:15 AM" */
export const Opens = ({ at, from }: { at: WallTime, from: CalendarDay }) =>
  <>
    {at.day === from
      ? ""
      : at.day === addDays(from, 1)
        ? `${relativeDay(1).toLocaleLowerCase()} `
        : <><Day of={at.day} weekday="short" />{" "}</>
    }
    <WallClock at={at} />
  </>
