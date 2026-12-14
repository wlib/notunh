// The pages that tell time, at each moment of a day and of a term that changes what they should say: before the halls
// open, while they're open, as they're about to close, after they have, on a UNH holiday, at a weekend, the night the
// clocks change, in finals week, and between terms. Each row is one page on a clock fixed at its moment, its data
// moved to that moment: the build's terms moved by whole weeks so this one is seven weeks into the first (with this
// week's Wednesday a holiday), and the menus and the laundry rooms' counts as of the moment. What each page should say
// is worked out here from the data, never from what the page says of itself. A known bug marks its rows by id

import type { Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { type Section, courseOf } from "../../../src/courses/course.mts"
import { menuDays, status } from "../../../src/dining/hours.mts"
import { ROOMS } from "../../../src/laundry/rooms.mts"
import { urlOf } from "../../../src/map/link.mts"
import { type Day, addDays, atClock, dayStart, daysBetween, localDay, localMinutes, offsetAt, weekday } from "../../../src/shared/time.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { routeMenus, shiftedMenus } from "../support/data.mts"
import { courses, onlyLater, placed, routeYear, shiftedYear, thisWeek } from "../flows/crs.support.mts"
import { dining, halls, menus } from "../flows/dine.support.mts"
import { routeCounts, summariesOf } from "../flows/laun.support.mts"
import { areaPath, parking, weekdayMeters } from "../flows/park.support.mts"
import { USNH_HOLIDAYS } from "../../../src/parking/holidays.mts"

// A route answers only where no service worker does
test.use({ ...phone, serviceWorkers: "block" })

const NOW = Date.now()

/** This week's Wednesday, a UNH holiday in every row's calendar */
const HOLIDAY = localDay(thisWeek(NOW, 2, "12:00"))

const year    = shiftedYear(NOW, 7, { calendar: { holidays: [HOLIDAY] } })
const running = year?.terms[0]
const next    = year?.terms[1]
const later   = onlyLater(year)

/** The next night from today on which Durham's clocks change */
const clocksChange = (() => {
  let day = localDay(NOW)
  for (let i = 0; i < 400 && offsetAt(dayStart(addDays(day, 1))) === offsetAt(dayStart(day)); i++)
    day = addDays(day, 1)
  return day
})()

type Moment = { name: string, at?: number, lacks?: string }

const MOMENTS: Moment[] = [
  { name: "before the halls open",           at: thisWeek(NOW, 1, "06:00") },
  { name: "while the halls are open",        at: thisWeek(NOW, 1, "12:00") },
  { name: "as the halls are about to close", at: thisWeek(NOW, 1, "20:45") },
  { name: "after the halls have closed",     at: thisWeek(NOW, 1, "23:30") },
  { name: "on a UNH holiday",                at: atClock(HOLIDAY, "12:00") },
  { name: "at a weekend",                    at: thisWeek(NOW, 5, "12:00") },
  { name: "the night the clocks change",     at: atClock(clocksChange, "01:30") },
  {
    name: "in finals week",
    ...running?.dates.finals ? { at: atClock(running.dates.finals[0], "10:00") } : { lacks: "the build's first term has no finals" }
  },
  {
    name: "between terms",
    ...running && next && daysBetween(running.to, next.from) > 1
      ? { at: atClock(addDays(running.to, Math.floor(daysBetween(running.to, next.from) / 2)), "12:00") }
      : { lacks: "the build has no two terms with days between them" }
  }
]

/** Whether a section meets again after an instant, on a weekday of a meeting's between its dates, a holiday aside */
const meetsAfter = (section: Section, at: number) =>
  section.meetings.some(({ days, end, from, to }) => {
    for (let day: Day = from > localDay(at) ? from : localDay(at); day <= to; day = addDays(day, 1))
      if (days.includes("MTWRFSU"[weekday(day)]) && day !== HOLIDAY && atClock(day, `${Math.floor(end / 60)}:${end % 60}`) > at)
        return true
    return false
  })

/** The term in session at an instant, its finals too, or else the next to begin, and a section of it that meets in a room */
const termAt = (at: number) => {
  const day = localDay(at)
  const term = year?.terms.find(({ from, to, dates }) => from <= day && day <= (dates.finals?.[1] ?? to)) ?? year?.terms.find(({ from }) => from > day)
  const section = placed(term)
  return term && section && { term, section }
}

/** A stay of two hours from an instant, as the page plans one, every quarter of an hour of it */
const stayFrom = (at: number) =>
  Array.from({ length: 8 }, (_, i) => at + i * 15 * 60_000)

/** Whether an instant, or a stay of two hours from it, is under the winter ban, which UNH starts on 1 January */
const isBanned = (at: number) =>
  stayFrom(at).some(t => /^\d{4}-(01-|02-|03-|04-01)/.test(localDay(t)) && localMinutes(t) < 7 * 60)

/** The day dining should show at an instant: that of the first hall's meal now or next, and its word, where it has a menu */
const menuDay = (at: number) => {
  const wall = { day: localDay(at), minute: localMinutes(at) }
  const standing = status(menus!.hours[halls[0].id], wall, menuDays(shiftedMenus(at)!, halls[0].id))
  const day = standing?.isOpen === false && standing.opens ? standing.opens.day : wall.day
  const word = day === wall.day ? "Today" : day === addDays(wall.day, 1) ? "Tomorrow" : undefined
  return word && Object.values(shiftedMenus(at)!.days).some(days => day in days) ? { day, word } : undefined
}

/**
 * A page that tells time: what it needs, where it is at an instant, its routes beside the year's and the menus', what it
 * should say then, and the known bug that keeps it from saying so, if any
 */
type Teller = {
  name:   string,
  lacks?: string,
  path:   (at: number) => string | undefined,
  route?: (page: Page, at: number) => Promise<unknown>,
  check:  (page: Page, at: number) => Promise<void>,
  known?: (at: number) => string | undefined
}

const TELLERS: Teller[] = [
  {
    name:  "the dining page",
    lacks: menus && halls.length ? undefined : "the build has no menus",
    path:  () => "/dining/",
    check: async (page, at) => {
      const { chosen, group, open: lit } = dining(page)
      const wall = { day: localDay(at), minute: localMinutes(at) }
      await expect(group("Day")).toBeVisible()
      // Each hall open by its hours, on a day it has a menu, is lit, and none other
      await expect(lit).toHaveCount(halls.filter(({ id }) => menus!.hours[id] && status(menus!.hours[id], wall, menuDays(shiftedMenus(at)!, id))?.isOpen).length)
      // The menu shown is of the day the first hall serves its meal now or next
      const shown = menuDay(at)
      if (shown)
        await expect(chosen("Day")).toContainText(shown.word)
    }
  },
  {
    name:  "the laundry rooms",
    path:  () => "/laundry/",
    route: (page, at) => routeCounts(page, () => summariesOf(at, ROOMS)),
    check: async page => {
      const [first] = ROOMS
      const row = page.getByRole("listitem").filter({ has: page.getByText(first.name, { exact: true }) })
      await expect(row).toContainText("2 of 6 washers free")
      await expect(row).toContainText("1 of 5 dryers free")
    }
  },
  {
    name:  "a parking area's page",
    lacks: weekdayMeters ? undefined : "the build has no meters that charge on weekdays alone",
    path:  () => areaPath(weekdayMeters!),
    check: async (page, at) => {
      const { heading, headline, facts } = parking(page)
      await expect(heading).toHaveText(weekdayMeters!.name)
      // Paid where any of the stay is, as one from 6 runs on into the hours that charge from 7
      const isPaid = stayFrom(at).some(t => weekdayMeters!.zone!.paid.some(({ days, hours }) => days.includes(weekday(localDay(t))) && hours[0] <= localMinutes(t) && localMinutes(t) < hours[1]))
      if (isBanned(at))
        await expect(headline).toHaveText("Winter ban may apply")
      else {
        await expect(headline).toHaveText(/^(Fits|Doesn't fit)$/)
        await expect(facts(/^(Pay|Free)/).first()).toContainText(localDay(at) === HOLIDAY || localDay(at) in USNH_HOLIDAYS.days ? "Free: UNH holiday" : isPaid ? "Pay" : "Free outside paid hours")
      }
    }
  },
  {
    name:  "the course's page of the term in session or next",
    path:  at => {
      const found = termAt(at)
      return found && urlOf({ kind: "course", code: courseOf(found.section) })
    },
    check: async (page, at) => {
      const { section } = termAt(at)!
      const { heading } = courses(page)
      await expect(heading).toContainText(courseOf(section))
      await expect(heading).toContainText(section.title)
    }
  },
  {
    name:  "a section's page of the term in session or next",
    path:  at => {
      const found = termAt(at)
      return found && urlOf({ kind: "section", term: found.term.code, crn: found.section.crn })
    },
    check: async (page, at) => {
      const { section } = termAt(at)!
      const { heading, panel } = courses(page)
      await expect(heading).toHaveText(section.title)
      if (meetsAfter(section, at)) {
        await expect(panel.getByText(/^(Next|First class)\b/i).filter({ visible: true }).first()).toBeVisible()
        await expect(panel).not.toContainText("No more meetings this term.")
      }
      else
        await expect(panel.getByText("No more meetings this term.")).toBeVisible()
    }
  },
  {
    name:  "a section's page of a term to come",
    lacks: later ? undefined : "the build lacks a term to come with a course of its own",
    path:  () => urlOf({ kind: "section", term: later!.term.code, crn: later!.section.crn }),
    check: async (page, at) => {
      const { heading, panel } = courses(page)
      await expect(heading).toHaveText(later!.section.title)
      expect(meetsAfter(later!.section, at)).toBe(true)
      await expect(panel.getByText(/^(Next|First class)$/).or(panel.getByText("No more meetings this term."))).toBeVisible()
      await expect(panel).not.toContainText("No more meetings this term.")
    }
  }
]

for (const teller of TELLERS)
  test.describe(teller.name, () => {
    test.skip(!year || teller.lacks !== undefined, teller.lacks ?? "the build has no terms")
    for (const moment of MOMENTS) {
      const known = moment.at === undefined ? undefined : teller.known?.(moment.at)
      test(`${known ? `[${known}] ` : ""}${teller.name} tells the time right ${moment.name}`, async ({ page, fixture }) => {
        const path = moment.at === undefined ? undefined : teller.path(moment.at)
        test.skip(path === undefined, moment.lacks ?? "the build has no term in session or to come then with a section that meets in a room")
        test.fail(known !== undefined)
        const at = moment.at!
        await page.clock.setFixedTime(at)
        await routeYear(page, year!)
        await routeMenus(page, at)
        await teller.route?.(page, at)
        await open(page, fixture.origin, path!)
        await teller.check(page, at)
      })
    }
  })
