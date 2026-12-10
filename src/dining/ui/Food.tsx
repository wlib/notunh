/** @jsxImportSource bruh/browser */

// A food in a menu or search results, opening to its ingredients and nutrition

import type { BruhChild } from "bruh/browser"
import { r } from "bruh/reactive"
import uFuzzy from "@leeoniya/ufuzzy"
import { NUTRIENTS, type Food, type FoodSummary } from "../menus.mts"
import { isMayContain, mayContainIn, nameOf, partsOf, type Ingredient } from "../ingredients.mts"
import type { Match } from "../search.mts"
import { focusedFood, foodOf } from "../state.mts"
import { notLoaded } from "../../shell/observed.mts"
import { Count, List, Quantity } from "../../shell/intl.tsx"

/** Text with uFuzzy's matched ranges marked */
const marked = (text: string, ranges?: number[]) =>
  ranges
    ? uFuzzy.highlight<BruhChild[], BruhChild>(
        text,
        ranges,
        (part, isMatched) => isMatched ? <mark>{part}</mark> : part,
        [],
        (parts, part) => [...parts, part]
      )
    : text

const DIET_BADGES: Record<string, string> = { Vegan: "VG", Vegetarian: "V", Halal: "H" }

/** Vegan already says vegetarian */
const shownDiets = (food: FoodSummary) =>
  food.diets.filter(diet => diet !== "Vegetarian" || !food.diets.includes("Vegan"))

// Clauses like "Contains 2% or less of" or "May contain" lead into what follows, rather than being made of it
const isLeadIn = (name: string) => /^contains?\b|\bof( the following( \p{L}+)?)?$/iu.test(name) || isMayContain(name)

/** An ingredient and what it's made of, inline as on a label */
const IngredientText = ({ ingredient, found }: { ingredient: Ingredient, found: Match["ingredients"] }): BruhChild => {
  const name = nameOf(ingredient)
  const parts = partsOf(ingredient)
  const items = parts.map(part => <IngredientText ingredient={part} found={found} />)
  return [
    marked(name, found.get(name)),
    parts.length > 0 && (
      isLeadIn(name)
        ? [": ", <List type="unit" items={items} />]
        : [" (", <List type="unit" items={items} />, ")"]
    )
  ]
}

const FoodDetails = ({ food, found }: { food: Food, found: Match["ingredients"] }) => {
  const nutrients = NUTRIENTS.filter(({ key }) => food.nutrition[key] !== undefined)
  return (
    <>
      {food.description && <p>{food.description}</p>}
      {(food.serving || food.stars) &&
        <p class="muted">
          {food.serving && <>Serving: {food.serving}</>}
          {food.serving && food.stars && " · "}
          {food.stars && <>Guiding Stars {"★".repeat(food.stars)}</>}
        </p>
      }
      {food.contains.length > 0 &&
        <p><strong>Contains</strong> <List items={food.contains} /></p>
      }
      {food.ingredients &&
        <>
          <p><strong>Ingredients</strong></p>
          <ul class="ingredients">
            {food.ingredients.map(ingredient => <li><IngredientText ingredient={ingredient} found={found} /></li>)}
          </ul>
        </>
      }
      {nutrients.length > 0 &&
        <dl class="nutrition">
          {nutrients.map(({ key, label, unit }) =>
            <div>
              <dt>{label}</dt>
              <dd>{unit ? <Quantity value={food.nutrition[key]!} unit={unit} digits={1} /> : <Count value={food.nutrition[key]!} />}</dd>
            </div>
          )}
        </dl>
      }
    </>
  )
}

/**
 * Why a food matched a search by its ingredients, three at most: what it's made of, then what its label says it may
 * contain, as that, like "In butter; may contain peanut"
 */
const Excerpt = ({ found, ingredients = [] }: { found: Match["ingredients"], ingredients?: Ingredient[] }) => {
  const maybe = mayContainIn(ingredients)
  const shown = [...found].slice(0, 3)
  const [held, mayHold] = [shown.filter(([name]) => !maybe.has(name)), shown.filter(([name]) => maybe.has(name))]
  const items = (list: typeof shown) =>
    <List items={list.map(([name, ranges]) => marked(name, ranges))} />
  return (
    <span class="food-excerpt muted">
      {held.length > 0 && <>In {items(held)}</>}
      {held.length > 0 && mayHold.length > 0 && "; "}
      {mayHold.length > 0 && <>{held.length > 0 ? "may" : "May"} contain {items(mayHold)}</>}
    </span>
  )
}

export const FoodItem = ({ food, match, children }: { food: FoodSummary & Pick<Food, "ingredients">, match?: Match, children?: BruhChild }) => {
  const found = match?.ingredients ?? new Map()
  // Details are only loaded once opened, since most never are, and kept once they have been
  const full = foodOf(food.file)
  const isOpened = r(false)
  const body =
    <div class="food-details">
      {() => {
        if (!isOpened.value)
          return
        const loaded = full.last.value?.value
        return (
          loaded                          ? <FoodDetails food={loaded} found={found} /> :
          full.error.value !== undefined ? <p class="muted">{notLoaded(["this food's details"])}</p> :
                                           <p class="muted">Loading…</p>
        )
      }}
    </div>
  const details: HTMLDetailsElement =
    <details
      class="food"
      ontoggle={() => {
        if (details.open)
          isOpened.value = true
      }}
    >
      <summary>
        <span class="food-name">{marked(food.name, match?.name)}</span>
        <span class="food-tags">
          {shownDiets(food).map(diet => <abbr class="diet" title={diet}>{DIET_BADGES[diet] ?? diet}</abbr>)}
          {/* Zero is what placeholders like "Salad Bar" list, not a measurement */}
          {food.calories ? <span class="muted"><Count value={food.calories} /> cal</span> : undefined}
        </span>
        {!match?.name && found.size > 0 && <Excerpt found={found} ingredients={food.ingredients} />}
        {children}
      </summary>
      {body}
    </details>

  if (!match && focusedFood.peek() === food.file) {
    focusedFood.value = undefined
    details.open = true
    requestAnimationFrame(() => details.scrollIntoView({ block: "center" }))
  }
  return <li>{details}</li>
}
