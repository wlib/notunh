// The map page's state: your location, the live buses, which you're on, your trip, today's events and what's yours of
// them, the courses and your finals, your calendars, parking, the rooms to book, the campus now, the page the sheet
// shows, and what the map shows. Starting it starts its polling and watching, in a scope of its own, and stop ends
// them, so the page owns the one it starts, and a test can make its own

import { Scope, runIn } from "bruh/reactive"
import { type MapData, loadMapData } from "./data.mts"
import { createLocation } from "./location.mts"
import { createLive } from "./live.mts"
import { createRiding } from "./riding.mts"
import { createTrip } from "./trip.mts"
import { createView } from "./view.mts"
import { createToday } from "./today.mts"
import { createSaves } from "./saves.mts"
import { createCoursesState } from "./courses.mts"
import { createCalendars } from "./calendars.mts"
import { createPage } from "./page.mts"
import { createParkingState } from "./parking.mts"
import { createRooms } from "./rooms.mts"
import { createFinals } from "./finals.mts"
import { createCampus } from "./campus.mts"
import { isLeftOver } from "../../shell/lifecycle.mts"

export const createMapState = (data: MapData) => {
  const scope = new Scope()
  return runIn(scope, () => {
    const location = createLocation()
    const live = createLive(data)
    const riding = createRiding({ ...data, ...location, ...live })
    const trip = createTrip({ ...data, ...location, ...live, ...riding })
    const today = createToday({ ...data, ...live })
    const saves = createSaves({ ...data, ...live, pins: today.pins })
    const courses = createCoursesState({ ...data, ...live })
    const calendars = createCalendars({ ...data, ...live, ...courses })
    const parking = createParkingState(data)
    const rooms = createRooms({ ...data, ...courses })
    const finals = createFinals({ ...data, ...live, ...courses })
    const campus = createCampus({ ...data, ...live })
    const state = { ...data, ...location, ...live, ...riding, ...trip, ...today, ...saves, ...courses, ...calendars, ...parking, ...rooms, ...finals, ...campus, ...createPage({ isLeftOver }) }
    return { ...state, ...createView(state), stop: () => scope.dispose() }
  })
}

export type MapState = ReturnType<typeof createMapState>

/** The page's map state, for its views to read as they show, once the page has started it */
export let state: MapState

/** Starts the page's map state from its bundled data */
export const startMap = async () =>
  state = createMapState(await loadMapData())
