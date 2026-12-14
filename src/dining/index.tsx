/** @jsxImportSource bruh/browser */

import "../shell/index.mts"
import "./index.css"

import { mount } from "bruh/browser"
import { index, isSearching } from "./state.mts"
import { PageHead } from "../shell/ui.tsx"
import { ClockTime, Day } from "../shell/intl.tsx"
import { HOUR, localDay } from "../shared/time.mts"
import { now as clock } from "../shell/lifecycle.mts"
import { Controls } from "./ui/Controls.tsx"
import { MenuView, SearchView } from "./ui/views.tsx"

/**
 * ms after the menus were read that the page says dishes may have changed: half a day, so menus read before dawn
 * (scripts/dining/menus.mts) say so from mid-afternoon, when UNH Dining has been seen changing dinner, and not at lunch
 */
const MENUS_STALE = 12 * HOUR

const App = () =>
  <main class="dining">
    <PageHead page="Dining" sheet="/map/dining" />
    <Controls />
    {() => {
      const { fetched } = index.value
      return fetched > 0 && clock.value - fetched >= MENUS_STALE &&
        <p class="notice muted" role="status">Dishes may have changed since these menus were read</p>
    }}
    {() => isSearching.value ? <SearchView /> : <MenuView />}
    <footer class="muted">
      {/* With its date, so menus read long ago, as on a break, don't pass for this week's */}
      Menus come from UNH Dining and were last updated {() =>
        <><Day of={localDay(index.value.fetched)} weekday="short" month="short" day="numeric" /> at <ClockTime at={new Date(index.value.fetched)} /></>
      }.
      The diet and allergen tags are theirs, so if you have a serious allergy, check with the dining staff too.
    </footer>
  </main>

mount(document.getElementById("app")!, () => <App />)
