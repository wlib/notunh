/** @jsxImportSource bruh/browser */

// Search, then which hall, day, and meal, and the filters for diets and allergens

import { r, watch } from "bruh/reactive"
import type { BruhChild } from "bruh/browser"
import { MEALS, type Filters } from "../menus.mts"
import { index, days, hall, chooseHall, day, chooseDay, meals, menu, preferredMeal, chooseMeal, query, isSearching, filters, toggleFilter } from "../state.mts"
import { Day } from "../../shell/intl.tsx"
import { DayName, mealName } from "./common.tsx"
import { HallHours, OpenDot } from "./Hours.tsx"
import { capture } from "../../shell/usage.tsx"

const servedMeals = r(() =>
  MEALS.filter(meal => Object.values(index.value.days).some(days => Object.values(days).some(day => day.meals.includes(meal))))
)

const Segmented = <T extends string,>({ label, options, selected, choose, disabled }: {
  label: string,
  options: { value: T, label: BruhChild }[],
  selected: () => T,
  choose: (value: T) => void,
  disabled?: (value: T) => boolean
}) =>
  <div class="segmented" role="group" aria-label={label}>
    {options.map(option =>
      <button
        type="button"
        aria-pressed={r(() => selected() === option.value ? "true" : "false")}
        disabled={r(() => disabled?.(option.value) ?? false)}
        onclick={() => choose(option.value)}
      >
        {option.label}
      </button>
    )}
  </div>

const SearchInput = () => {
  const input: HTMLInputElement =
    <input
      type="search"
      placeholder="Search for a food or ingredient"
      aria-label="Search for a food or ingredient"
      enterkeyhint="search"
      autocomplete="off"
      autocorrect="off"
      autocapitalize="off"
      spellcheck="false"
      oninput={() => {
        // A search counted as it starts, never what's searched for
        if (!isSearching.peek() && input.value.trim().length >= 2)
          capture("dining_searched")
        query.value = input.value
      }}
    />
  watch([query], () => {
    if (input.value !== query.value)
      input.value = query.value
  })
  return input
}

const Days = () =>
  <div class="sideways days" role="group" aria-label="Day"><div>
    {() => days.value.map(each =>
      <button
        type="button"
        aria-pressed={r(() => day.value === each ? "true" : "false")}
        onclick={() => {
          chooseDay(each)
          capture("dining_day_switched", { days_ahead: days.peek().indexOf(each) })
        }}
      >
        <span><DayName of={each} /></span>
        <span class="muted"><Day of={each} month="short" day="numeric" /></span>
      </button>
    )}
  </div></div>

const FilterChips = ({ kind, items }: { kind: keyof Filters, items: string[] }) =>
  <div class="chips">
    {items.map(item =>
      <button
        type="button"
        class="chip"
        aria-pressed={r(() => filters.value[kind].has(item) ? "true" : "false")}
        onclick={() => {
          toggleFilter(kind, item)
          // Which kind of filter, never which diet or allergen
          capture("dining_filter_toggled", { kind, on: filters.peek()[kind].has(item) })
        }}
      >
        {item}
      </button>
    )}
  </div>

const FiltersPanel = () => {
  const count = r(() => filters.value.diets.size + filters.value.avoid.size)
  return (
    <details class="filters">
      <summary>
        Diets and allergens{() => count.value ? ` · ${count.value} on` : ""}
      </summary>
      <p class="eyebrow">Only show</p>
      {() => <FilterChips kind="diets" items={index.value.diets} />}
      <p class="eyebrow">Hide anything with</p>
      {() => <FilterChips kind="avoid" items={index.value.contains} />}
    </details>
  )
}

export const Controls = () =>
  <div class="controls">
    <SearchInput />
    {() => !isSearching.value &&
      <>
        <Segmented
          label="Dining hall"
          options={index.value.halls.map(({ id, name }) => ({ value: id, label: <><OpenDot id={id} />{name}</> }))}
          selected={() => hall.value}
          choose={value => {
            chooseHall(value)
            capture("dining_hall_switched")
          }}
        />
        <HallHours />
        <Days />
        <Segmented
          label="Meal"
          options={servedMeals.value.map(meal => ({ value: meal, label: mealName(meal) }))}
          selected={() => menu.value?.meal ?? preferredMeal.value ?? ""}
          choose={value => {
            chooseMeal(value)
            capture("dining_meal_switched", { meal: value })
          }}
          disabled={value => !meals.value.includes(value)}
        />
      </>
    }
    <FiltersPanel />
  </div>
