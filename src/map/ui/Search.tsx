/** @jsxImportSource bruh/browser */

// One search, three fields: the home's, which answers with a page, and Directions' from and to, which take a place
// each. What's typed is searched among the places the map knows, and with Photon for addresses and anywhere else, the
// places nearer the trip's other end, or you, first, as are those chosen often on this device, which an empty field
// suggests. The home's and where to also find rooms to book, parking, instructors, sections, rooms, events and
// programs, and the home's the halls' menus for a search for food, each a labelled group, as do the fraternities and
// sororities whose houses the map doesn't place, and the home's finds UNH's phone numbers and the app's pages too. The
// places come first in the home's unless what's typed names another group better, as "parking" names Parking, and
// all that's local comes before anything Photon finds further off; Enter opens the first row as drawn. A place found
// by the home's search opens its page, a stop its own, and anywhere else, as an address, directions there

import type { BruhChild } from "bruh/browser"
import { type Read, own, r, watch } from "bruh/reactive"
import { type Place, createNameSearch, isNamedBy } from "../../places/search.mts"
import { CHAPTERS, aliasesOf, isPlaced } from "../../places/chapters.mts"
import * as photon from "../../places/photon.mts"
import { distance } from "../../geo/projection.mts"
import { Icon } from "../../shell/ui.tsx"
import { state } from "../state/map.mts"
import { capture } from "../../shell/usage.tsx"
import { remembered } from "../../shell/state.mts"
import { CourseResults, Group } from "./Courses.tsx"
import { ParkingResults, parkingFound } from "./Parking.tsx"
import { DiningResults, meansFood } from "./Campus.tsx"
import { ChapterKind, DayName, EventResults, Row, eventsFound, placeOrTown } from "./Pages.tsx"
import { ProgramResults, programsFound } from "./Program.tsx"
import { PhoneResults } from "./Phones.tsx"
import { SeriesResults, seriesFound } from "./Explore.tsx"
import { SportResults } from "./Sports.tsx"
import { SpaceResults, wantRoomsFor } from "./Rooms.tsx"
import { HOUR, addDays, atClock, hhmm, localDay, nextAt } from "../../shared/time.mts"
import { carried, today } from "../../shell/lifecycle.mts"
import { foundBy } from "../../shared/words.mts"
import { courseOf } from "../../courses/course.mts"
import { phonesFor } from "../phones.mts"
import { sportsFor } from "../sports.mts"
import type { Page } from "../link.mts"

type Field = "search" | "from" | "to"

/** The field being typed in, whose suggestions lie over the home's list, or take the ways' place in directions */
export const editing = r<Field>()
const query = r("")
/**
 * What's found for what's typed, as one value, so it changes at once: the places the map knows, those Photon names
 * among them, Photon's others further off, which list after everything local, and whether Photon was asked and
 * couldn't answer, failing or taking too long
 */
type Results = { local: Place[], remote: Place[], failed?: true }
const results = r<Results>({ local: [], remote: [] })
/** The option the arrow keys moved to, by its index among the options, where 0 is "Your location" in the planner's fields */
const moved = r<number>()

// Fewer places than this found here, Photon is asked too
const FEW      = 3
const FREQUENT = 5     // places chosen often, suggested before anything's typed
const KEPT     = 50    // places remembered as chosen, the most often chosen kept
const PATIENCE = 8_000 // ms Photon has to answer before it's said it couldn't
const SAME     = 150   // m apart a place of Photon's and one of the map's by its name may be and still be the one place

type Chosen = Place & { uses: number }

const isChosen = (value: unknown): value is Chosen => {
  const { lat, lon, name, uses }: { lat?: unknown, lon?: unknown, name?: unknown, uses?: unknown } = Object(value)
  return typeof lat === "number" && typeof lon === "number" && typeof name === "string" && typeof uses === "number"
}

/** The places chosen on this device, most often first, and how many times each */
const chosen = remembered<Chosen[]>("map-chosen", stored => Array.isArray(stored) ? stored.filter(isChosen) : [])

const isSamePlace = (a: Place, b: Place) =>
  a.name === b.name && a.lat === b.lat && a.lon === b.lon

/** Counts a place chosen, unless it's you or a dropped pin, which aren't places to choose again */
const remember = (place: Place) => {
  if (place.isYou || place.name === "Dropped pin")
    return
  const uses = 1 + (chosen.peek().find(other => isSamePlace(other, place))?.uses ?? 0)
  const { lat, lon, name } = place
  chosen.value = [{ lat, lon, name, uses }, ...chosen.peek().filter(other => !isSamePlace(other, place))]
    .sort((a, b) => b.uses - a.uses)
    .slice(0, KEPT)
}

/** The trip's other end from the planner's field being typed in */
const otherEnd = () => {
  const field = editing.value
  return field && field !== "search" ? state[field === "from" ? "to" : "from"].value : undefined
}

/** Whether "Your location" is an option: in the planner's fields, unless the other end is you, or will be once you're found */
const offersYou = () =>
  editing.value === "from" ? state.to.value?.isYou !== true :
  editing.value === "to"   && !state.startsFromYou.value && state.from.value?.isYou !== true

/** Suggestions, without the trip's other end, as a trip from somewhere to itself is no trip */
const options = r((): (Place | undefined)[] => {
  const other = otherEnd()
  // Derived rather than suggested, as the list shows the same moment the field is focused, and follows the places
  // chosen as one more is
  const places = query.value.trim()
    ? [...results.value.local, ...results.value.remote]
    : chosen.value.slice(0, FREQUENT).map(({ lat, lon, name }) => ({ lat, lon, name }))
  return [...offersYou() ? [undefined] : [], ...places.filter(option => !(other && isSamePlace(option, other)))]
})

/**
 * The option Enter takes and the field points at, by its index among the options: the one the arrow keys moved to,
 * else in the planner's fields the first place, after "Your location" where that's offered, and in the home's the
 * first place, while the places lead; -1 for none, as when another group leads and Enter opens its first row
 */
const active = r(() => moved.value ?? (
  editing.value !== "search" ? query.value.trim() && offersYou() ? 1 : 0 :
  leader.value === "places" && results.value.local.length > 0 ? 0 : -1
))

/** A place of the map's as the one found, where it's that near it: a name alone may be a namesake's in another town */
const nearby = (place: Place, named: Place | undefined) =>
  named && distance(named, place) <= SAME ? named : undefined

/**
 * The places found here with Photon's: Photon names the town after the place, as "Stoke Hall, Durham", and one the
 * map knows there is the map's own, which opens its page, listed once with the rest it knows; the others are further off
 */
const combined = (local: Place[], found: Place[]): Results => {
  const places = [...local]
  const remote: Place[] = []
  for (const place of found) {
    const name = place.name.split(", ")[0]
    const named = nearby(place, placeOrTown(name))
    if (places.some(other => other.name === (named?.name ?? name) && nearby(place, other)))
      continue
    if (named)
      places.push({ lat: named.lat, lon: named.lon, name: named.name })
    else
      remote.push(place)
  }
  return { local: places, remote }
}

/** Suggestions for what's typed: the places the map knows, and Photon's, once it's had a moment to type more */
const suggest = () => {
  const text = query.value.trim()
  // Search answers instructors, sections and rooms, so the courses load from its first keystroke
  if (text && editing.peek() !== "from") {
    state.wantCourses()
    wantRoomsFor(text)
  }
  const other = otherEnd()
  const fix = state.location.peek()
  const local = state.searchPlaces.value(text, {
    near: other && !other.isYou ? other : fix,
    uses: place => chosen.peek().find(({ name }) => name === place.name)?.uses ?? 0
  })
  results.value = { local, remote: [] }
  moved.value = undefined
  // Only Photon knows addresses
  const isAddress = /\d/.test(text)
  if (text.length < 3 || local.length >= FEW && !isAddress)
    return

  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(async () => {
    const request = AbortSignal.any([signal, AbortSignal.timeout(PATIENCE)])
    const found = await photon.search(text, request).catch(() => undefined)
    if (!signal.aborted)
      results.value = found ? combined(local, found) : { local, remote: [], failed: true }
  }, 300)
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}

/** The stop a place is, by name and spot, where it's one the buses pick up at */
const stopOf = (place: Place) =>
  state.feed.peek().stops.find(stop => stop.name === place.name && stop.lat === place.lat && stop.lon === place.lon)

/**
 * Opens what the home's search found: a place the map knows by name, as its page; a stop, as its own; and anywhere
 * else, like an address, as directions there, leaving now
 */
const openFound = (place: Place) => {
  const named = nearby(place, placeOrTown(place.name))
  const stop = !named && stopOf(place)
  if (named)
    state.go({ kind: "place", name: named.name })
  else if (stop)
    state.go({ kind: "stop", id: stop.id })
  else {
    void state.directTo(place)
    state.go({ kind: "directions" })
  }
}

/** undefined means the current location */
const choose = async (option: Place | undefined) => {
  const field = editing.peek()
  if (!field)
    return
  const focused = document.activeElement as HTMLElement | null
  if (field === "search") {
    if (option) {
      remember(option)
      capture("place_chosen", { field, you: false })
      focused?.blur()
      openFound(option)
    }
    return
  }
  state.locationProblem.value = undefined
  const place = option ?? await state.useCurrentLocation()
  if (!place)
    return
  state[field].value = place
  remember(place)
  capture("place_chosen", { field, you: option === undefined })
  focused?.blur()
}

/**
 * Another group's row as a planner's field takes it, the place it names as the trip's end, as choosing that place
 * would; false in the home's search, where the row opens its own page
 */
export const chooseEnd = (place: Place) => {
  const field = editing.peek()
  if (!field || field === "search")
    return false
  void choose(place)
  return true
}

const OPTION  = "place-option-"
const RESULTS = "search-results"

const optionId = (i: number) => OPTION + i

/**
 * Opens the first of the home's search's results as drawn, whatever its group, as a tap on it would: a place as it's
 * chosen, any other row by the button or link it is, and nothing for a row that opens nothing
 */
const openFirst = () => {
  const row = document.getElementById(RESULTS)?.querySelector("[role=option], .found li")
  if (row?.id.startsWith(OPTION))
    void choose(options.peek()[Number(row.id.slice(OPTION.length))])
  else
    row?.querySelector<HTMLElement>("button, a[href]")?.click()
}

const PlaceInput = ({ field, label, placeholder }: { field: Field, label?: string, placeholder: string }) => {
  const place = field === "search" ? undefined : state[field]
  /** The name of the field's place, or for the start, "Your location" from the first, while you're still to be found */
  const named = r(() => place?.value?.name ?? (field === "from" && state.startsFromYou.value ? "Your location" : ""))
  const isEditing = r(() => editing.value === field)
  /** What the field shows, typed or the place's name, which Clear is offered for */
  const shown = r("")
  const show = (text: string) => {
    input.value = shown.value = text
  }

  const input: HTMLInputElement =
    <input
      type="text"
      inputmode="search"
      enterkeyhint="search"
      autocomplete="off"
      autocorrect="off"
      autocapitalize="off"
      spellcheck="false"
      placeholder={placeholder}
      aria-label={label ?? placeholder}
      role="combobox"
      aria-autocomplete="list"
      aria-controls="place-options"
      aria-expanded={r(() => isEditing.value ? "true" : "false")}
      aria-activedescendant={r(() => isEditing.value && active.value >= 0 && active.value < options.value.length ? optionId(active.value) : undefined)}
      onfocus={() => {
        editing.value = field
        // A trip's end shows its place's name, which isn't a search; the home's search shows what it's searching
        query.value = field === "search" ? input.value : ""
        input.select()
      }}
      onblur={() => {
        // The home's search keeps what's typed and its results as the keyboard goes away, so they can be scrolled
        // with the room that leaves; Clear and Escape put them away, and a page opened from them takes them
        if (field === "search" && input.value.trim() && !state.page.peek())
          return
        if (editing.peek() === field)
          editing.value = undefined
        show(named.peek())
      }}
      oninput={() => query.value = shown.value = input.value}
      onkeydown={event => {
        const count = options.peek().length
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault()
          // From none, down is the first and up the last
          const isDown = event.key === "ArrowDown"
          const from = active.peek() >= 0 ? active.peek() : isDown ? -1 : 0
          if (count > 0)
            moved.value = (from + (isDown ? 1 : count - 1)) % count
        }
        else if (event.key === "Enter")
          if (field === "search" && moved.peek() === undefined)
            openFirst()
          else
            void choose(options.peek()[active.peek()])
        // The home's search is cleared, which puts its results away, and keeps the focus, as a field to type in
        // again; a trip's end goes back to its place's name, as it would leaving the field
        else if (event.key === "Escape") {
          if (field === "search")
            query.value = shown.value = input.value = ""
          else
            input.blur()
        }
      }}
    />

  // Not while typing, as a trip from or to you changes as you walk
  if (place)
    watch([named], () => {
      if (editing.peek() !== field)
        show(named.value)
    })

  // What's typed in the home's search is still there, its results with it, after a reload for newer code
  if (field === "search") {
    const typed = carried("search", () => shown.peek())
    if (typeof typed === "string" && typed && !state.page.peek()) {
      editing.value = field
      show(query.value = typed)
    }
  }

  // Back from a page opened from search's results is back in the search, as it was typed, once the page has gone
  if (field === "search")
    watch([state.resumed, state.page], () => {
      const text = state.resumed.value
      if (text === undefined || state.page.value)
        return
      state.resumed.value = undefined
      // Once the home shows again, as a hidden field can't take focus
      setTimeout(() => {
        input.focus()
        show(query.value = text)
      })
    })

  return (
    <label class={field === "search" ? "search-field" : "place-input"}>
      {field === "search" ? <Icon name="search" /> : <span class="place-label">{label}</span>}
      {input}
      {() => shown.value &&
        <button
          type="button"
          class="clear"
          aria-label={`Clear ${(label ?? "search").toLowerCase()}`}
          // Keeps focus in the field, so clearing what's typed doesn't blur it first. On mousedown, as WebKit sends no
          // click at all for a touch whose pointerdown is called off
          onmousedown={event => event.preventDefault()}
          onclick={() => {
            if (place) {
              place.value = undefined
              // A start cleared is no longer you, and the trip time goes with the destination, so it's cleared along
              if (field === "from")
                state.isFromYou.value = false
              else
                state.leaveNow()
            }
            show(query.value = "")
            input.focus()
          }}
        >
          <Icon name="close" />
        </button>
      }
    </label>
  )
}

/** A place to choose, by its index among the options, which the arrow keys move through */
const Option = ({ option, i }: { option: Place | undefined, i: number }) =>
  <li
    id={optionId(i)}
    role="option"
    aria-selected={r(() => active.value === i ? "true" : "false")}
    // Keeps focus in the field so it doesn't blur before choosing, which waits for the tap to end, as a drag that
    // scrolls the list cancels it instead. The click a touch would send after, which would land on whatever takes
    // the suggestions' place, like the week's list, is called off
    onpointerdown={event => event.preventDefault()}
    onpointerup={() => choose(option)}
    ontouchend={event => event.preventDefault()}
  >
    {option ? option.name : <><Icon name="locate" /> Your location</>}
  </li>

/** The chapters whose houses the map doesn't place, which search finds by any of their names as it does those it does */
const UNPLACED = CHAPTERS.filter(chapter => !isPlaced(chapter))
const searchUnplaced = createNameSearch(UNPLACED.map(chapter => [chapter.name, ...aliasesOf(chapter)]))

/** The chapters not on the map found by what's typed, best first */
const chaptersFound = (text: string) =>
  searchUnplaced(text).slice(0, 3).map(({ index }) => UNPLACED[index])

/** Search's chapters not on the map, each saying so, with its house's address where that's known, and linking to UNH's page for it */
const ChapterResults = ({ query }: { query: Read<string> }) =>
  () => {
    const found = chaptersFound(query.value)
    return found.length > 0 && (
      <Group label="Fraternities and sororities">
        {found.map(chapter =>
          <li>
            <a class="row" href={chapter.url} target="_blank" rel="noopener">
              <span class="row-what">
                <strong class="truncate">{chapter.name}</strong>
                <span class="muted truncate"><ChapterKind chapter={chapter} /> · {chapter.house ? `${chapter.house.address}, not on the map` : "No house on the map"}</span>
              </span>
              <span class="row-state">›</span>
            </a>
          </li>
        )}
      </Group>
    )
  }

/** The app's pages search finds by a word of their own, as "washer" finds Laundry and "next bus" Buses (src/shared/words.mts) */
const PAGES: { name: string, page: Page, words: string[] }[] = [
  { name: "Laundry", page: { kind: "laundry" }, words: ["laundry", "washers", "dryers", "washing", "drying"] },
  { name: "Buses",   page: { kind: "buses" },   words: ["buses", "shuttles", "schedules", "routes", "transit", "connectors"] }
]

const pagesFound = (text: string) =>
  PAGES.filter(({ words }) => foundBy(text, [], String, words).isPage)

/** Search's pages of the app for what's typed */
const PageResults = ({ query }: { query: Read<string> }) =>
  () => {
    const found = pagesFound(query.value)
    return found.length > 0 && <Group label="Campus">{found.map(({ name, page }) => <Row what={name} standing="›" onclick={() => state.go(page)} />)}</Group>
  }

/**
 * How well what's typed names a group of search's results, the lower the better: 1 for one of its rows named just
 * so, 2 for the group asked for by a word of its own, as "parking" or "scores", 3 for a row whose name starts with
 * what's typed, as said, and otherwise not at all
 */
const rankOf = (text: string, names: readonly string[], isAsked = false) =>
  names.some(name => isNamedBy(name, text, true)) ? 1 :
  isAsked                                         ? 2 :
  names.some(name => isNamedBy(name, text))       ? 3 :
                                                    Infinity

/** Where the places rank among the groups: first for one named just so, after the groups asked for for one it starts, and else after any a row of starts */
const placesRank = (text: string) =>
  results.value.local.some(({ name }) => isNamedBy(name, text, true)) ? 0 :
  results.value.local.some(({ name }) => isNamedBy(name, text))       ? 2.5 :
                                                                      4

type ResultGroup = {
  key:    string,
  /** The fields whose search lists it */
  fields: Field[],
  rank:   (text: string) => number,
  View:   (props: { query: Read<string> }) => BruhChild
}

/**
 * The groups of search's results under the places, in the order drawn, unless one leads. Made when asked for, as the
 * views they're drawn by import this one
 */
const groupsOf = (): ResultGroup[] => [
  { key: "pages", fields: ["search"], View: PageResults, rank: text => rankOf(text, [], pagesFound(text).length > 0) },
  // A number named as a part of the app is, as "Parking" is, is that part's, so the numbers lead only when asked for
  {
    key:    "phones",
    fields: ["search"],
    View:   PhoneResults,
    rank:   text => {
      const { isPage, phones } = phonesFor(text)
      return rankOf(text, [], isPage && !phones.length)
    }
  },
  {
    key:    "spaces",
    fields: ["search", "to"],
    View:   SpaceResults,
    rank:   text => rankOf(text, state.searchSpaces.value(text, state.now.value * 1000, state.roomStanding).found.map(({ space }) => space.where))
  },
  {
    key:    "courses",
    fields: ["search", "to"],
    View:   CourseResults,
    rank:   text => {
      const found = state.courses.value?.search(text)
      return found ? rankOf(text, [
        ...found.people.map(({ name }) => name),
        ...found.sections.flatMap(({ section }) => [section.title, `${courseOf(section)} ${section.title}`, `${courseOf(section)} ${section.section}`, section.crn]),
        ...found.rooms.map(({ where }) => where)
      ]) : Infinity
    }
  },
  { key: "dining", fields: ["search"], View: DiningResults, rank: text => rankOf(text, [], meansFood(text) && state.hallsNow.value.length > 0) },
  {
    key:    "parking",
    fields: ["search", "to"],
    View:   ParkingResults,
    rank:   text => {
      const { isParking, named } = parkingFound(text)
      return rankOf(text, named.map(({ name }) => name), isParking)
    }
  },
  { key: "series",   fields: ["search", "to"], View: SeriesResults,  rank: text => rankOf(text, seriesFound(text).map(({ name }) => name)) },
  { key: "events",   fields: ["search", "to"], View: EventResults,   rank: text => rankOf(text, eventsFound(text).map(({ title }) => title)) },
  { key: "programs", fields: ["search", "to"], View: ProgramResults, rank: text => rankOf(text, programsFound(text).map(({ title }) => title)) },
  { key: "chapters", fields: ["search", "to"], View: ChapterResults, rank: text => rankOf(text, chaptersFound(text).flatMap(chapter => [chapter.name, ...aliasesOf(chapter)])) },
  { key: "sports",   fields: ["search"],       View: SportResults,   rank: text => rankOf(text, [], sportsFor(text, []).isPage) }
]

/**
 * The group the home's search's results lead with: the places, unless what's typed names another better (rankOf),
 * the first in the order drawn of those that name it as well. The planner's fields take a place, so lead with them
 */
const leader = r(() => {
  const text = query.value.trim()
  if (editing.value !== "search" || !text)
    return "places"
  let best = { key: "places", rank: placesRank(text) }
  for (const { key, fields, rank } of groupsOf()) {
    const ranked = fields.includes("search") ? rank(text) : Infinity
    if (ranked < best.rank)
      best = { key, rank: ranked }
  }
  return best.key
})

/**
 * The places for what's typed, and the groups of everything else the field's search finds, the home's phone numbers
 * (Phones.tsx), rooms to book (Rooms.tsx), parking (Parking.tsx), the instructors, sections and rooms (Courses.tsx),
 * events (Pages.tsx), programs (Program.tsx), and the halls' menus (Campus.tsx) among them, the one what's typed
 * names best first; all before the places Photon finds further off. What can't be found says so
 */
export const Suggestions = () => {
  const field = editing.peek()!
  const isFar = (option: Place | undefined) => option !== undefined && results.value.remote.includes(option)
  const places =
    <ul class="suggestions" id="place-options" role="listbox">
      {() => options.value.map((option, i) => !isFar(option) && <Option option={option} i={i} />)}
    </ul>
  const groups = groupsOf().filter(({ fields }) => fields.includes(field))
  /** Whether nothing's listed, which the groups each decide for themselves, so it's read from what they've drawn */
  const isEmpty = r(false)
  const found: HTMLElement =
    <div
      class="suggested"
      id={RESULTS}
      // A planner's field keeps focus as a row's tapped, so it's still the field the row's choice is for (chooseEnd).
      // On mousedown, as WebKit sends no click at all for a touch whose pointerdown is called off
      onmousedown={field === "search" ? undefined : (event: MouseEvent) => event.preventDefault()}
    >
      {() => {
        const lead = groups.find(({ key }) => key === leader.value)
        return [
          ...lead ? [<lead.View query={query} />] : [],
          places,
          ...groups.filter(group => group !== lead).map(({ View }) => <View query={query} />)
        ]
      }}
      {() => results.value.remote.length > 0 &&
        <ul class="suggestions" role="listbox" aria-label="Further off">
          {options.value.map((option, i) => isFar(option) && <Option option={option} i={i} />)}
        </ul>
      }
      {() => results.value.failed && <p class="notice" role="status">Addresses couldn't be looked up just now</p>}
      {() => isEmpty.value && query.value.trim().length >= 2 && <p class="notice muted" role="status">Nothing found for “{query.value.trim()}”</p>}
    </div>
  const drawn = new MutationObserver(() => isEmpty.value = !found.querySelector("li"))
  drawn.observe(found, { childList: true, subtree: true })
  own(() => drawn.disconnect())
  isEmpty.value = !found.querySelector("li")
  return found
}

// As long as the map's open, whichever view its fields are in: what's typed is searched, and what's typed in the
// home's search, while it's searched, is kept for a page opened from its results to go back to. From the first thing
// typed, as the map's state has only started once there's a field to type in
watch([query], suggest, { skipFirst: true })
watch([editing, query], () => {
  state.searching.value = editing.value === "search" && query.value.trim() ? query.value : undefined
}, { skipFirst: true })

/** Whether something's typed in the home's search, so its suggestions lie over the week; focus alone changes nothing */
export const isSearching = r(() => editing.value === "search" && query.value.trim() !== "")

/** The home's search, with You in it, and Directions beside it */
export const SearchRow = () =>
  <div class="search-row">
    <PlaceInput field="search" placeholder="Search campus" />
    <button type="button" class="round" aria-label="You" title="You" onclick={() => state.go({ kind: "you" })}><Icon name="person" /></button>
    <button type="button" class="round" aria-label="Directions" title="Directions" onclick={() => state.go({ kind: "directions" })}><Icon name="navigate" /></button>
  </div>

const LocationNotice = () =>
  () =>
    state.isLocating.value      ? <p class="notice muted" role="status">Finding your location…</p> :
    state.locationProblem.value ? <p class="notice" role="status">{state.locationProblem.value}</p> :
                                  undefined

/** How many days on a trip may be planned for, today included */
const DAYS = 7

/**
 * Leave now, leave at a time, or be there by one, on a day: today, or a day of the week ahead, which a time of today
 * already past rolls on to tomorrow, the day picked saying so; and saving the trip, once it's to somewhere by a time
 */
const When = () => {
  const { by, at, to } = state
  /** The time asked, to leave at or be there by, in epoch seconds */
  const asked = r(() => by.value ?? at.value)
  /** A day and a time of it in epoch seconds, as the next time that comes: today's once past is tomorrow's */
  const secondsOf = (day: string, time: string) => {
    const ms = atClock(day, time)
    return (ms > Date.now() || day !== localDay(Date.now()) ? ms : nextAt(time, Date.now())) / 1000
  }
  /** Shows the time asked in the fields, the day picked as it means it */
  const show = () => {
    const seconds = asked.peek()
    time.value = seconds === undefined ? "" : hhmm(seconds * 1000)
    day.value = seconds === undefined ? today.peek() : localDay(seconds * 1000)
  }
  /** Sets the time asked, to leave at or be there by as asked already, else as given, and shows it as it's taken */
  const ask = (seconds: number, isArriving = at.peek() === undefined) => {
    ;(isArriving ? state.arriveBy : state.leaveAt)(seconds)
    show()
  }
  const time: HTMLInputElement =
    <input
      type="time"
      aria-label={r(() => at.value === undefined ? "Arrive by" : "Leave at")}
      onchange={() => {
        if (time.value)
          ask(secondsOf(day.value || localDay(Date.now()), time.value))
      }}
    />
  const day: HTMLSelectElement =
    <select
      aria-label="Day"
      onchange={() => {
        const seconds = asked.peek()
        ask(secondsOf(day.value, time.value || hhmm(seconds === undefined ? Date.now() : seconds * 1000)))
      }}
    >
      {() => {
        // Today and the days after it, and the day asked where that's further on
        const days = Array.from({ length: DAYS }, (_, i) => addDays(today.value, i))
        const shown = asked.value === undefined ? undefined : localDay(asked.value * 1000)
        return [...days, ...shown && !days.includes(shown) ? [shown] : []].map(each => <option value={each} {...each === (shown ?? today.value) && { selected: true }}><DayName day={each} /></option>)
      }}
    </select>
  watch([asked], show)
  /** The next whole hour, until a time is picked */
  const nextHour = () =>
    secondsOf(localDay(Date.now()), hhmm(Math.ceil(Date.now() / HOUR) * HOUR))
  return (
    <div class="when" role="group" aria-label="When">
      <button type="button" class="chip" aria-pressed={r(() => asked.value === undefined ? "true" : "false")} onclick={state.leaveNow}>Leave now</button>
      <button
        type="button"
        class="chip"
        aria-pressed={r(() => at.value === undefined ? "false" : "true")}
        onclick={() => {
          if (at.peek() === undefined)
            ask(asked.peek() ?? nextHour(), false)
          time.focus()
        }}
      >
        Leave at
      </button>
      <button
        type="button"
        class="chip"
        aria-pressed={r(() => by.value === undefined ? "false" : "true")}
        onclick={() => {
          if (by.peek() === undefined)
            ask(asked.peek() ?? nextHour(), true)
          time.focus()
        }}
      >
        Arrive by
      </button>
      {day}
      {time}
      {() => to.value !== undefined && by.value !== undefined && !state.isGoalSaved.value &&
        <button type="button" class="chip" onclick={() => { state.saveGoal(); capture("goal_saved") }}><Icon name="star" /> Save trip</button>
      }
    </div>
  )
}

/** Where from and where to, and when: the directions page's fields */
export const Planner = () =>
  <>
    <form class="planner" onsubmit={event => event.preventDefault()}>
      <div class="planner-fields">
        <PlaceInput field="from" label="From" placeholder="Search or tap the map" />
        <PlaceInput field="to"   label="To"   placeholder="Where to?" />
      </div>
      <button
        type="button"
        class="round"
        aria-label="Swap start and destination"
        onclick={() => void state.swap()}
      >
        <Icon name="swap" />
      </button>
      <When />
    </form>
    <LocationNotice />
  </>
