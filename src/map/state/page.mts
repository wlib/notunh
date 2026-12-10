// The page the map's sheet shows over the home, at its link (src/map/link.mts). Opening one adds to the browser's
// history, so Back goes back through what was opened, to the search it was opened from, or to the map from a page
// this visit didn't open, scrolled as it was left. Each page says what it's called, for the Back that returns to it,
// and the place it's at, which the map shows. Reactive values only, no DOM

import { own, r } from "bruh/reactive"
import type { Place } from "../../places/search.mts"
import { type Page, isSameView, pageOf, urlOf, viewOf } from "../link.mts"

/** Where a page is on the map, and its marker's label there, "Kingsbury Hall · 2:10 PM", with the page's view it's of */
export type Focus = { place: Place, label: string, view: string }

/**
 * What a page's entry in the history keeps: how many pages deep this visit has gone, so Back only goes back through
 * its own, what Back returns to, by name, the search it was opened from, to return to with what was typed, what's
 * typed in the page's own field, as the list of programs' search, to find as it was left, and how far down it was as
 * another opened over it, which a reload between doesn't lose
 */
type Entry = { depth: number, back: string, search?: string, typed?: string, scrolled?: number }

const entry = (): Partial<Entry> =>
  Object(history.state)

/**
 * The page shown, from the address the map opened at, following Back and Forward until its scope is disposed. One an
 * earlier visit was left on, reloaded for a fresh start (isLeftOver in src/shell/lifecycle.mts), is the map's home
 * instead, as a place or directions from hours ago wasn't asked for now
 */
export const createPage = ({ isLeftOver = false } = {}) => {
  const opened = pageOf(globalThis.location.pathname, globalThis.location.search)
  if (isLeftOver && opened)
    history.replaceState(null, "", urlOf())
  const page = r(isLeftOver ? undefined : opened)
  /** What the page shown is called, as its Back says it, and where it is, which the map marks, as the page says them */
  const name = r<string>()
  const focus = r<Focus>()
  /** What Back returns to, by name: "Map", "Search", or the page before */
  const backTo = r(entry().back ?? "Map")
  /** What's typed in search while it's open, so a page opened from its results returns to it */
  const searching = r<string>()
  /** What was typed in the search a page was opened from, once Back has returned to it, for search to take up again */
  const resumed = r<string>()
  /** How far down the page shown is scrolled, as the sheet says */
  const scrolled = r(0)
  /** Where the sheet scrolls the page just shown to: the top of one opened, or where one returned to was left */
  const scrollTo = r({ top: 0 })

  /** How many pages deep the history is at the page shown, the map's home 0 */
  const depth = () => entry().depth ?? 0
  /**
   * How far down each page in the history was as it was last left this load, by depth, else as its entry kept it when
   * another opened over it. Back and Forward only reach a page that's been left since it opened, so one opened over
   * another's place in the history never reads what that one left
   */
  const scrolls: number[] = []
  /** The depth of the page shown, as history.state has already moved on by the time Back or Forward says so */
  let shownDepth = depth()
  /** The search the page shown was opened from, to return to however Back is taken: the sheet's, the browser's, or a swipe */
  let shownSearch = entry().search

  /**
   * Marks where a page is, or that it's nowhere, only while that page is the one shown. A view taken off the sheet
   * stops with its scope, as the page is mounted (index.tsx), and whatever of one still ran must never move the map
   * from the page shown
   */
  const focusAt = (of: Page, at?: Omit<Focus, "view">) => {
    if (isSameView(of, page.peek()))
      focus.value = at && { ...at, view: viewOf(of) }
  }

  /** Shows a page, and for one opened or returned to, where to scroll it to, keeping where the one shown was left */
  const show = (next: Page | undefined, top?: number) => {
    if (!isSameView(next, page.peek())) {
      name.value = undefined
      focus.value = undefined
    }
    backTo.value = entry().back ?? "Map"
    if (top !== undefined) {
      scrolls[shownDepth] = scrolled.peek()
      shownDepth = depth()
      shownSearch = entry().search
      scrollTo.value = { top }
    }
    page.value = next
  }

  /**
   * Shows a page, or the map for none, as a new entry in the history, opened from the page shown, or the home's search
   * open, which a page opened over stays typed in beneath it
   */
  const go = (next?: Page) => {
    const search = next && !page.peek() && searching.peek()
    const back = search ? "Search" : page.peek() ? name.peek() ?? "Back" : "Map"
    history.replaceState({ ...entry(), scrolled: scrolled.peek() }, "")
    history.pushState({ depth: depth() + 1, back, ...search && { search } } satisfies Entry, "", urlOf(next))
    show(next, 0)
  }

  /**
   * Changes the page shown in place, its link with it, without an entry in the history: as parking's fields do, which
   * keeps where it's scrolled, or with another page, as the event a form posted, which starts at its top. Another page
   * in place of one this visit opened at, as a form opened at its own link, has the map put beneath it, so Back stays
   * in the map
   */
  const amend = (next?: Page) => {
    const isAnother = !isSameView(next, page.peek())
    if (isAnother && next && page.peek() && depth() === 0) {
      history.replaceState(null, "", urlOf())
      history.pushState({ depth: 1, back: "Map" } satisfies Entry, "", urlOf(next))
    }
    else
      history.replaceState(history.state, "", urlOf(next))
    show(next, isAnother ? 0 : undefined)
  }

  /**
   * Leaves a page that's done, as a form saved is: Back to the page it was opened over, or, for one opened at its own
   * link, with the page given in its place
   */
  const done = (next?: Page) =>
    depth() > 0 ? back() : amend(next)

  /** Back to what was shown before, the search it was opened from with what was typed, or to the map from a page this visit opened at */
  const back = () => {
    if (depth() > 0)
      history.back()
    else {
      history.replaceState(null, "", urlOf())
      show(undefined, 0)
    }
  }

  const following = new AbortController()
  addEventListener("popstate", () => {
    const left = { depth: shownDepth, search: shownSearch }
    show(pageOf(globalThis.location.pathname, globalThis.location.search), scrolls[depth()] ?? entry().scrolled ?? 0)
    // Back from a page opened from search is back in it, with what was typed
    if (depth() < left.depth && left.search !== undefined)
      resumed.value = left.search
  }, { signal: following.signal })
  own(() => following.abort())

  /** What's typed in the page shown's own field, as its entry keeps it */
  const typed = () =>
    entry().typed ?? ""
  /** Keeps what's typed in the page shown's own field in its entry, so Back to it finds it as it was left */
  const keepTyped = (text: string) =>
    history.replaceState({ ...entry(), typed: text }, "")

  return { page, name, focus, focusAt, backTo, searching, resumed, scrolled, scrollTo, depth, go, amend, done, back, typed, keepTyped }
}
