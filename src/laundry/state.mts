// Which room is open, the favorites, every room's counts, and what the open room's machines are doing: reactive
// values only, no DOM

import { type Read, r, runIn, watch } from "bruh/reactive"
import { type Observed, poll } from "bruh/time"
import { STARRED, pathOf, readStarred, roomAtPath, roomName } from "./rooms.mts"
import { COUNTS_POLL, askCounts } from "./counts.mts"
import { KINDS, assessRoom, type Kind, type RoomLive, type RoomSummary } from "./infer.mts"
import { Usual, emptyUsual, slotOf, unpack, type UsualWeek } from "./model.mts"
import { getJson } from "../shared/json.mts"
import { LIVE, reported } from "../shell/observed.mts"
import { latest } from "../shell/build.mts"
import { isVisible, now } from "../shell/lifecycle.mts"
import { toggled } from "../shell/state.mts"
import { synced } from "../shell/sync.mts"
import { capture } from "../shell/usage.tsx"

// Each room answers from a 30 s cache, so polling the open one faster would only show the same answer
const ROOM_POLL_MS = 30_000
/**
 * Counts older than this say when they were made, even while asking succeeds. The collector polls every 5 minutes
 * (15 overnight) and its answer is cached for 5, so counts only get this old once something has fallen behind
 */
export const COUNTS_FRESH_MS = 30 * 60_000

/** The hour of the week in Durham, reaching what depends on it only when it changes */
export const hourOfWeek = r(() => slotOf(now.value))

const favorite = synced(STARRED, readStarred, set => [...set])
export const favorites: Read<Set<string>> = favorite

export const toggleFavorite = (id: string) =>
  void favorite.edit(set => toggled(set, id)).then(next => capture("laundry_favorite_toggled", { on: next.has(id) }))

//#region The open room, at its own path, so a favorite can be bookmarked or opened from the home screen

const pathname = r(location.pathname)
/** Whether the open room was opened from the list in this visit, which its history entry says, so Back is to the list */
export const isFromList = r(history.state?.isFromList === true)
addEventListener("popstate", () => {
  pathname.value = location.pathname
  isFromList.value = history.state?.isFromList === true
})

export const openRoom = r(() => roomAtPath(pathname.value))
/** Whether the path is a room's that there's no such room for, which the service worker serves this page for too */
export const isUnknownRoom = r(() => openRoom.value === undefined && pathname.value !== "/laundry/")

export const open = (id: string | undefined) => {
  isFromList.value = id !== undefined && openRoom.peek() === undefined
  history.pushState({ isFromList: isFromList.value }, "", pathOf(id))
  // Never which room, as it says where someone lives
  if (id)
    capture("laundry_room_opened", { favorite: favorites.value.has(id) })
  pathname.value = pathOf(id)
  // Each view starts at its top, as a new page would
  scrollTo(0, 0)
}

watch([openRoom], () => {
  document.title = `${openRoom.value ? `${roomName(openRoom.value)} · ` : ""}Laundry · notunh`
})

//#endregion

//#region Live

/** Every room's counts as the collector last saw them, as last answered while the page is in view, and how asking for them is going */
export const counted = poll(r(), askCounts, { active: isVisible, ...COUNTS_POLL })
/** Every room's counts, by id; empty until the first answer */
export const summaries = r(() => counted.last.value?.value.rooms ?? {})

/** Each room opened so far as last fetched live, by id, and how asking for it is going; rooms not opened yet are missing */
export const rooms = r<Record<string, Observed<RoomLive>>>({})

// Only the open room is asked for live, so a visit costs the vendor a request a room opened rather than one a room.
// Each room's poll is kept once opened, asking only while it's open and the page is in view, so what an earlier visit
// to the room learned stays its evidence until a newer answer comes
watch([openRoom], () => {
  const id = openRoom.value
  if (id && !rooms.peek()[id]) {
    const room = runIn(undefined, () => poll(r(id), reported((id, signal) => getJson<RoomLive>(`/api/laundry/rooms/${encodeURIComponent(id)}`, { signal, cache: "no-store" })), {
      active: r(() => isVisible.value && openRoom.value === id),
      every:  ROOM_POLL_MS,
      ...LIVE
    }))
    room.last.peek()
    rooms.value = { ...rooms.peek(), [id]: room }
  }
})

/** A room's counts: from its live answer while that's fresher than the collector's, else the collector's */
export const summaryOf = (id: string, at: number): RoomSummary | undefined => {
  const [room, summary] = [rooms.value[id]?.last.value?.value, summaries.value[id]]
  return room && (!summary || room.at >= summary.at) ? assessRoom(room, at).summary : summary
}

//#endregion

//#region Usually

const bundled = await latest("usual", Usual, emptyUsual)

/**
 * When each room is usually busy, by kind, learned nightly and read from each newer build's as it comes, leaving out
 * kinds never watched; empty until it loads
 */
export const usual = r(() => Object.fromEntries(Object.entries(bundled.value.rooms).map(([room, kinds]) => [room, Object.fromEntries(
  Object.entries(kinds).flatMap(([kind, week]) => {
    const read = unpack(week)
    return read ? [[kind, read]] : []
  })
) as Partial<Record<Kind, UsualWeek>>])))

// A room whose tightest kind usually has this share of its machines free in an hour or more is usually quiet then,
// and one with this share or less usually busy. Rooms are seldom full, so the chance that any one machine is free
// hardly moves (never under 0.65 in a term's model) and can't tell a busy hour from a quiet one; the share free does.
// Across the rooms' week in the model through Dec 6, about half the hours are quiet by this, and a few busy
const QUIET = 0.65
const BUSY = 0.35

/** "quiet" or "busy" when a room usually is in an hour of the week, going by whichever kind is tighter */
export const usually = (id: string, slot: number) => {
  const shares = KINDS.flatMap(kind => {
    const week = usual.value[id]?.[kind]
    return week?.total ? [week.hours[slot].free / week.total] : []
  })
  if (!shares.length)
    return undefined
  const tightest = Math.min(...shares)
  return tightest >= QUIET ? "quiet" : tightest <= BUSY ? "busy" : undefined
}

//#endregion
