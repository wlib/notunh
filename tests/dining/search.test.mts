// The search of the dining page (src/dining/search.mts) against the small words of a query: "mac and cheese" is a
// search for mac and for cheese, and "and" alone is a search for nothing

import { test, expect } from "vitest"
import fc from "fast-check"
import { createSearch } from "../../src/dining/search.mts"

// Words of dishes and ingredients, none within a typo of another, nor of a small word
const WORDS = ["kale", "tofu", "cheddar", "quinoa", "salmon", "garlic", "pepper", "macaroni", "butter", "spinach", "walnut", "oregano"]
const SMALL = ["and", "with", "the", "or", "of"]

const aWord  = fc.constantFrom(...WORDS)
const aSmall = fc.constantFrom(...SMALL)

/** An ingredient as a label writes one: a word or two, some led or joined by a small word, as "and Caramel Color" is */
const anIngredient = fc.oneof(
  aWord,
  fc.tuple(aSmall, aWord).map(words => words.join(" ")),
  fc.tuple(aWord, aSmall, aWord).map(words => words.join(" "))
)

const aFood = fc.record({ name: fc.uniqueArray(aWord, { minLength: 1, maxLength: 2 }).map(words => words.join(" ")), ingredients: fc.uniqueArray(anIngredient, { minLength: 1, maxLength: 6 }) })

const has = (text: string, word: string) =>
  text.toLowerCase().split(" ").includes(word)

test("a food found by a query has every one of its words that isn't a small one, in its name or among its ingredients", () =>
  fc.assert(fc.property(fc.array(aFood, { minLength: 1, maxLength: 6 }), aWord, aSmall, aWord, (foods, first, small, second) => {
    for (const { food } of createSearch(foods)(`${first} ${small} ${second}`))
      for (const word of [first, second])
        expect([foods[food].name, ...foods[food].ingredients].some(text => has(text, word)), word).toBe(true)
  }))
)

test("[DINE-09] a query's small words find nothing by themselves, and no ingredient is shown as why a food matched for holding only one of them", () =>
  fc.assert(fc.property(fc.array(aFood, { minLength: 1, maxLength: 6 }), aWord, aSmall, aWord, (foods, first, small, second) => {
    const search = createSearch(foods)
    for (const { ingredients } of search(`${first} ${small} ${second}`))
      for (const shown of ingredients.keys())
        expect([first, second].some(word => has(shown, word)), `"${shown}" shown for "${first} ${small} ${second}"`).toBe(true)
    expect(search(small).map(({ food }) => foods[food].name)).toEqual([])
  }))
)
