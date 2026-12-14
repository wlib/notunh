/** @jsxImportSource bruh/browser */

import "../shell/index.mts"
import "./index.css"

import { r, untrack, watch } from "bruh/reactive"
import { mount } from "bruh/browser"
import { startMap } from "./state/map.mts"
import { DATA_WORDS } from "./state/data.mts"
import { missing, settled } from "../shell/build.mts"
import { askClock, isClockOff } from "../shell/clock.mts"
import { notLoaded } from "../shell/observed.mts"
import { AppTitle } from "../shell/ui.tsx"
import { Home } from "./ui/Home.tsx"
import { topUpClasses } from "./ui/Remind.tsx"
import { open as openReminder } from "./ui/Reminders.tsx"
import { RemindSheet } from "../reminders/ui/Sheet.tsx"
import { PageView, Toast, placeNamed } from "./ui/Pages.tsx"
import { Status } from "./ui/Buses.tsx"
import { isAsked, refreshVerified } from "./ui/You.tsx"
import { RideSuggestion } from "./ui/BusView.tsx"
import { editing } from "./ui/Search.tsx"
import { makeSheet, raise } from "./ui/sheet.mts"
import { capture } from "../shell/usage.tsx"
import { carried } from "../shell/lifecycle.mts"
import { type Page, CONTEXTS, isSameView } from "./link.mts"
import { PAGES, titled } from "../shell/pages.mts"
import { nameAt } from "../places/gazetteer.mts"
import { coarseName } from "../places/coarse.mts"
import type { Place } from "../places/search.mts"
import { localDay, localHour, weekday } from "../shared/time.mts"
import { type Kept, type Reminder, firstRide, replanned } from "../reminders/reminder.mts"
import { kept, loadKept, replan } from "./state/reminders.mts"

// The map's drawing, MapLibre's with it, is loaded beside the data, not ahead of it, so the sheet is usable first
const drawing = import("./render/map.mts")
const state = await startMap()

// Who this device is, asked once there's state to keep the finals a verified one is told (state/finals.mts)
refreshVerified()
const { from, to, itineraries, itinerary, buildings, feed, suggested, locationProblem, plansFor, walkingTo, located, heard, page, backTo } = state

// A trip a link plans opens on its directions; a link asking you to approve or confirm something opens You
// (ui/You.tsx). A trip kept from earlier in the visit shows only where the page shown is its directions, as nothing
// opens on a destination not asked for
if (!page.peek() && isAsked)
  state.amend({ kind: "you" })
else if (!page.peek() && state.linked)
  state.amend({ kind: "directions" })

/** The page shown, the same one while parking's fields change what it's asked for, so they keep their focus */
const shownPage = r(() => page.value, { isEqual: isSameView })
const isPage = r(() => shownPage.value !== undefined)

const mapElement = <div class="map" /> as HTMLElement
const grabber = <button type="button" class="grabber" /> as HTMLElement
// A phone whose clock is wrong is told, as every departure and "Leave now" here is worked out from it. Every answer
// of the Worker's says the time after this (src/shell/api.mts), a sync on coming back among them
void askClock()
let header!: HTMLElement
let body!: HTMLElement
let panel!: HTMLElement

// The map and its panel, mounted, so what a page's view started stops once another page takes its place
mount(document.getElementById("app")!, () => {
  // The map's title and how live the buses are, which opens them, or with a page shown, Back to what it was opened
  // from, which the sheet lowered still shows
  header =
    <header class="panel-header">
      <span class="panel-title" hidden={isPage}>
        <AppTitle page="Map" />
        <button type="button" class="status-button" onclick={() => state.go({ kind: "buses" })}><Status /> ›</button>
      </span>
      <button type="button" class="back" hidden={r(() => !isPage.value)} aria-label={r(() => `Back to ${backTo.value}`)} onclick={() => state.back()}>
        <span aria-hidden="true">‹</span> {backTo}
      </button>
    </header>

  // The body, all of the panel that scrolls, under its grabber and header. The home stays put beneath a page, hidden,
  // so the search and the week are as they were once Back returns to them
  body =
    <div class="panel-body">
      <div class="panel-content">
        {() => {
          const what = missing.value.flatMap(name => DATA_WORDS[name] ?? [])
          return what.length > 0 && <p class="notice" role="status">{notLoaded(what)}</p>
        }}
        {() => isClockOff.value && <p class="notice" role="status">This device's clock is off, so the times here may be wrong</p>}
        <RideSuggestion />
        <div hidden={isPage}><Home /></div>
        {/* Only another page replaces the one shown: what a view reads as it's made, like the clock, is its own to follow */}
        {() => {
          const page = shownPage.value
          return page && untrack(() => <PageView page={page} />)
        }}
      </div>
    </div>

  panel =
    <aside class="panel">
      {grabber}
      {header}
      {body}
      <Toast />
      <RemindSheet />
    </aside>
  // The panel first, so the keyboard reaches the search before the map's controls, which it's painted over anyway
  return [panel, mapElement]
})

const sheet = makeSheet(panel, grabber, header, body, { hasPage: () => isPage.peek(), back: state.back })
// How far down the page shown is, for the history to keep as another opens over it
body.addEventListener("scroll", () => state.scrolled.value = sheet.scrolled(), { passive: true })
// A page opened starts at its top, and one returned to is where it was left, once the views swapped in have rendered.
// The page a reload for newer code opens is where it was, held there as its rows load above it
let scrolledBefore = carried("scrolled", () => sheet.scrolled())
watch([state.scrollTo], () => queueMicrotask(() => {
  if (typeof scrolledBefore === "number")
    sheet.scrollTo(scrolledBefore, { isHeld: true })
  else
    sheet.scrollTo(state.scrollTo.peek().top)
  scrolledBefore = undefined
  // Kept as asked for at once, as the scroll's own event comes a frame later, and Back or Forward may come before it
  state.scrolled.value = sheet.scrolled()
}))
// The keyboard's focus follows the pages: a page opened, or put in the place of another, starts at its heading, unless
// it's put focus somewhere in it already, as Directions does in To; Back gives it to what opened the page returned to,
// where that's still there to take it. What had focus last in the panel is what opened a page, as the home hidden
// under one loses it
let lastFocused: Element | null = null
panel.addEventListener("focusin", event => lastFocused = event.target as Element)
/** What opened the page over each in the history, by its depth */
const openers: (Element | null)[] = []
let shownDepth = state.depth()
watch([shownPage], () => {
  const left = shownDepth
  const depth = shownDepth = state.depth()
  if (depth > left)
    openers[left] = lastFocused
  const opener = depth < left ? openers[depth] : undefined
  queueMicrotask(() => {
    const view = body.querySelector<HTMLElement>(".view")
    if (opener instanceof HTMLElement && opener.isConnected && opener.getClientRects().length > 0)
      opener.focus({ preventScroll: true })
    else if (view && !view.contains(document.activeElement))
      view.querySelector<HTMLElement>("h1[tabindex]")?.focus({ preventScroll: true })
  })
}, { skipFirst: true })
// The tab's title names the page shown, once it's said what it's called, as the Worker titles its link
// (worker/preview.mts), and is the map's own on the home
watch(() => {
  const shown = shownPage.value
  const called = state.name.value
  if (!shown)
    document.title = PAGES["/map/"].title
  else if (called)
    document.title = titled(called, CONTEXTS[shown.kind])
})
// Something new to show brings the sheet back up
watch([from, to, page], raise, { skipFirst: true })
// And so does a question or a problem for you
watch(() => {
  if (suggested.value || locationProblem.value)
    raise()
})

// A trip planned is counted once both its ends are chosen, but not again as one from or to you moves with you, nor
// for one kept from earlier. Its ends are counted as coarse places, and it's sent unlinked (src/shell/events.mts)
const ends = r(() => from.value && to.value && `${from.value.name}\n${to.value.name}`)
let planned = ends.peek()
watch([ends], () => {
  if (ends.value && ends.value !== planned) {
    const named = [...buildings.peek(), ...feed.peek().stops]
    const at = Date.now()
    const [fromName, toName] = [from.peek()!, to.peek()!].map(end => coarseName(end, named, feed.peek().stops))
    capture("trip_planned", {
      from:         fromName,
      to:           toName,
      hour_of_week: weekday(localDay(at)) * 24 + localHour(at),
      itineraries:  itineraries.peek().length,
      rides_bus:    itinerary.peek()?.legs.some(leg => leg.kind === "ride") ?? false,
      walk_only:    !itineraries.peek().length
    })
  }
  planned = ends.value
})

// A reminder's trip, planned again now: from where you are, where it was from there, its way if that's still
// offered, else the best way now, or walking so as to be there by its time; a visit's, the best way by bus or on
// foot (src/shared/visit.mts). One walked for now stays as it was
const plannedAgain = (reminder: Kept): Reminder | undefined => {
  const here = from.peek()?.isYou ? from.peek() : undefined
  const start = reminder.from.isYou ? here : reminder.from
  if (!start || (!firstRide(reminder) && reminder.by === undefined && reminder.at === undefined))
    return
  const options =
    reminder.visit && reminder.by !== undefined ? state.waysBy(start, reminder.to, reminder.by) :
    firstRide(reminder)                         ? plansFor(start, reminder.to, reminder) :
                                                  [walkingTo(start, reminder.to, reminder)]
  return replanned(feed.peek(), reminder, options, state.now.peek())
}

/**
 * ms to wait for where you are, for live data, and for the walking network and the model, which load after the rest
 * (map/index.html.tsx), before the reminders' trips are planned again, else not this time: a plan from straight
 * walks would move a reminder's leave time, and the Worker would be told
 */
const REPLAN_WAIT_MS = 20_000

// A notification's tap opens /map/?reminder=<id>, which brings its trip back, from where you are if it was, and
// the link is then dropped from the URL as ?to= is. With any reminders kept still ahead, each is planned again as
// the map loads, once where you are and the live buses are known, so the plan is from where you are and as live
// as the one kept, and the Worker told where that moves its leave time or changes its first bus
const link = new URLSearchParams(globalThis.location.search).get("reminder")
if (link !== null)
  history.replaceState(history.state, "", globalThis.location.pathname)

// Class reminders go on to their sections' next meetings from the courses, which load for one kept, and are topped
// up from them as they load, so a room changed or a meeting dropped is what's queued (src/reminders/queue.mts)
watch([kept], () => {
  if ([...kept.value.values()].some(reminder => reminder.queue))
    state.wantCourses()
})
watch([state.courses, state.later], () => {
  if (state.courses.value)
    void topUpClasses(state.resolveClass)
})
void loadKept().then(async () => {
  const reminder = link === null ? undefined : kept.peek().get(link)
  if (reminder) {
    await openReminder(reminder)
    state.amend({ kind: "directions" })
  }
  if (!kept.peek().size)
    return
  const isReady = await Promise.race([Promise.all([located, heard, settled("walk"), settled("model")]).then(() => true), new Promise<false>(resolve => setTimeout(resolve, REPLAN_WAIT_MS, false))])
  if (isReady)
    await replan(plannedAgain)
})

/** The planner's field being typed in as the map was touched, which a spot tapped then is for ("Search or tap the map") */
let picking: typeof editing.value
mapElement.addEventListener("pointerdown", () => picking = editing.peek(), { capture: true })
/** The spot a tap last dropped a pin at, as named once that's known, while it's where the trip goes */
let dropped: Place | undefined
/** Done with the field typed in, and its keyboard */
const doneTyping = () =>
  (document.activeElement as HTMLElement | null)?.blur()

const { createMap } = await drawing
createMap(
  mapElement,
  panel,
  state,
  tap => {
    const shown = page.peek()
    // In directions, the field being typed in as the map was touched, which whatever's tapped then is for
    const field = shown?.kind === "directions" && (picking === "from" || picking === "to") ? picking : undefined
    if ((tap.kind === "place" || tap.kind === "area") && field) {
      const place = tap.kind === "area" ? tap.place : placeNamed(tap.name)
      const end = field === "from" ? from : to
      if (place)
        end.value = place
      doneTyping()
    }
    // A place tapped opens its page, as its marker, its outline and a search for it all do; a parking area, a stop or
    // a bus its own. The page shown, tapped again, stays as it is
    else if (tap.kind !== "spot") {
      const next: Page =
        tap.kind === "place" ? { kind: "place", name: tap.name } :
        tap.kind === "area"  ? { kind: "area", id: tap.id } :
        tap.kind === "stop"  ? { kind: "stop", id: feed.peek().stops[tap.stop].id } :
                               { kind: "bus", id: tap.id }
      if (!isSameView(next, shown))
        state.go(next)
      if (tap.kind === "place")
        capture("place_opened")
    }
    else {
      // A spot tapped is one end of the trip only when asked for: the end whose field was being typed in, else a pin
      // dropped there, the trip's way there, from the home alone. Anywhere else it puts away what the map marks, the
      // page's place or the pin dropped, as tapping off something does, and leaves a page without one be
      if (!field && shown) {
        const isDropped = shown.kind === "directions" && dropped !== undefined && to.peek() === dropped
        if (isDropped) {
          to.value = dropped = undefined
          state.leaveNow()
        }
        if (isDropped || state.focus.peek())
          state.back()
        return
      }
      const end = field === "from" ? from : to
      const place = tap.place
      end.value = place
      if (end === to)
        dropped = place
      doneTyping()
      nameAt(state.gazetteer.peek(), place, tap.hints).then(name => {
        if (name && end.peek() === place) {
          end.value = { ...place, name }
          if (dropped === place)
            dropped = end.peek()
        }
      }, () => {})
      if (shown?.kind !== "directions")
        state.go({ kind: "directions" })
    }
  }
)
