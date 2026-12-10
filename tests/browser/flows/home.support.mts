// The home's days as a spec makes them: events of its own, at times it picks from a fixed noon today, at a building
// the build has, answered in place of the build's events, so nothing depends on what tonight's calendars said

import type { Page } from "@playwright/test"
import type { Event, Org, Pin } from "../../../src/social/event.mts"
import { type Day, atClock, localDay } from "../../../src/shared/time.mts"
import { patternOf, things } from "../support/data.mts"

/** A building the build has, which every event here is at */
export const PLACE = things.place.ordinary?.name ?? "Thompson Hall"

/** Noon today in Durham, which a spec fixes the page's clock at, so the rest of today is half a day long whenever it runs */
export const noonToday = () =>
  atClock(localDay(Date.now()), "12:00")

/** An event of a spec's own: a one-off talk from 25Live, an hour long unless told, at the building, or as told */
export const anEvent = (id: string, title: string, start: number, more: Partial<Event> = {}): Event =>
  ({ id, title, start, end: start + 3_600_000, place: PLACE, where: PLACE, source: "25live", url: "https://www.unh.edu/", ...more })

/** A club's meeting on a day, as Wildcat Link's clubs post them, which recurs by its kind and folds with others */
export const meeting = (club: string, day: Day, at: string): Event =>
  anEvent(`presence:${club}/meeting/${day}`, `${club[0].toUpperCase()}${club.slice(1)} Club meeting`, atClock(day, at), { source: "presence" })

/** A home game of UNH's, to come, as Athletics lists it in the events, with no result yet */
export const aGame = (id: string, sport: string, opponent: string, start: number): Event =>
  anEvent(`athletics:${id}`, `UNH ${sport} vs ${opponent}`, start, { source: "athletics", game: { sport, opponent, home: true } })

/** A public event someone posted, as the Worker lists it, with one time */
export const aPin = (id: string, title: string, start: number): Pin =>
  ({ ...anEvent(id, title, start, { source: "pin", url: `/map/event/${id}` }), description: "", visibility: "public", times: [], marks: [], going: 0 })

/** Answers the page's events with these alone, its clubs with those given, and Athletics' own list of games with none */
export const routeOwnEvents = (page: Page, now: number, events: readonly Event[], orgs: readonly Org[] = []) =>
  page.route(patternOf("events"), route => route.fulfill({ json: { fetched: now, events, orgs, games: [] } }))
