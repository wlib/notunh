// UNH's holidays as parking keeps them, when its permits are suspended and its meters free "on UNH holidays or
// shutdowns" (Parking Policies). The academic calendar the build reads from 25Live (src/courses/calendar.mts) names
// only some, its "University Holiday" entries; the authority is USNH's yearly Systemwide Holiday Schedule, a PDF whose
// fonts map their glyphs by a table the parking check's PDF reader (pdfLines, sources.mts) doesn't follow, and HR
// adds days to it on its page, as it did 25 November 2026. So those are kept by hand, in holidays.json, with where
// they're from and when they were checked: add each year's once USNH posts it. They're parking's alone, as a USNH
// holiday isn't always a day without classes (J-Term's online classes start on one)

import * as v from "valibot"
import kept from "./holidays.json" with { type: "json" }
import { Day } from "../shared/time.mts"

/** USNH's holidays as kept by hand: where they're from, when that was checked, and each day's name */
export const USNH_HOLIDAYS = v.parse(v.object({ source: v.string(), checked: Day, days: v.record(Day, v.string()) }), kept)

/** The days parking takes as UNH holidays: the academic calendar's and USNH's, in order */
export const holidaysOf = (calendar: { holidays: readonly Day[] }): Day[] =>
  [...new Set([...calendar.holidays, ...Object.keys(USNH_HOLIDAYS.days)])].sort()
