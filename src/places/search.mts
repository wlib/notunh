// Searching places by name, fuzzily as the dining page searches foods: stops, laundry and dining, and everything the
// gazetteer names, without asking anyone. A place may go by other names too, its aliases, as a fraternity's house by
// its letters and nicknames, and is found by any of them as by its name

import { type Point, distance } from "../geo/projection.mts"
import { fuzzySearch, latinize, spellGreek } from "../shared/fuzzy.mts"

const LIMIT      = 6
// A match ranks by how far down uFuzzy's order it is, from 0 for the best to MATCH for the worst, as its order among
// many alike, like every place named "… Hall", says little. Nearer and more often chosen places then rise above it
const MATCH      = 10
const PER_KM     = 1 // for each km farther away
const PER_DOUBLE = 5 // for each doubling of the times it's been chosen
// What a name typed exactly ranks as, in place of its order among the matches: ahead of any other match, however near
// or often chosen, so of several named exactly so, as the four Minis are, the nearest and most chosen come first. An
// alias typed exactly ranks half that, so a place's own name beats another's nickname
const EXACT      = -1e6

/** Somewhere to go from or to */
export type Place = {
  lat:  number,
  lon:  number,
  name: string,
  /** Where you are, moving with you */
  isYou?: true
}

/** What a search ranks matches by beyond how well they match: how near `near` they are, and how often they've been chosen */
export type Ranking = { near?: Point, uses?: (place: Place) => number }

/**
 * Text as a search compares it, as it's said: Greek letters spelled out, as "ΣΦΕ" is "Sigma Phi Epsilon", "&" as
 * "and", and without accents or apostrophes, so "womens" is "Women's"
 */
const searchable = (text: string) =>
  latinize(spellGreek(text)).replaceAll("&", " and ").replace(/['’]/g, "").replace(/\s+/g, " ").trim()

/** Text as an exact match compares it: case, spaces and punctuation aside, so "t hall", "T-Hall" and "THall" are one */
const keyOf = (text: string) =>
  searchable(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")

/**
 * Text as its words are said, lowercased, punctuation between words a space and within one nothing: "T-Hall" as "t
 * hall" and "thall" alike
 */
const saidOf = (text: string) =>
  [" ", ""].map(within => searchable(text).toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, within).replace(/\s+/g, " ").trim())

/**
 * Whether what's typed is a name as said, or, unless `exactly`, its first words: "b lot" names "B Lot", and "cs 518"
 * names "CS 518 (01)" by its start
 */
export const isNamedBy = (name: string, typed: string, exactly = false) => {
  const said = saidOf(name)
  return saidOf(typed).some(start => start !== "" && said.some(said => said === start || !exactly && said.startsWith(`${start} `)))
}

// A key typed this long or longer finds one a letter off, as "mubb" finds "MUB", where shorter would find too much
const NEAR_KEY = 4

/** Whether two keys are one letter apart: one dropped, added, changed, or two beside each other swapped */
const isOneOff = (a: string, b: string) => {
  if (Math.abs(a.length - b.length) > 1 || a === b)
    return false
  let i = 0
  while (a[i] === b[i])
    i++
  return a.length === b.length
    ? a.slice(i + 1) === b.slice(i + 1) || a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
    : (a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1))
}

/**
 * Searches things by their names, each by any of its own, the first its own name and the rest what else it's called:
 * every thing found, once, best first, and whether one of its names is just what's searched, case, spaces and
 * punctuation aside, and whether that's its own name. Those named just so come first, found whether or not the fuzzy
 * search finds them, as it may not for a short name like "MUB" among longer ones
 */
export const createNameSearch = (namesOf: readonly (readonly string[])[]) => {
  const rows = namesOf.flatMap((names, index) => names.map((name, i) => ({ index, name: searchable(name), isOwn: i === 0 })))
  const names = rows.map(({ name }) => name)
  const byKey = new Map<string, Map<number, boolean>>()
  for (const { index, name, isOwn } of rows) {
    const exact = byKey.get(keyOf(name)) ?? new Map<number, boolean>()
    byKey.set(keyOf(name), exact.set(index, isOwn || (exact.get(index) ?? false)))
  }
  return (query: string) => {
    const needle = searchable(query.trim())
    if (!needle)
      return []
    const key = keyOf(needle)
    const found = new Map<number, { isExact: boolean, byName: boolean }>([...byKey.get(key) ?? []].map(([index, byName]) => [index, { isExact: true, byName }]))
    const fuzzy = fuzzySearch(names, needle).map(({ index: row }) => rows[row])
    const add = (index: number) => {
      if (!found.has(index))
        found.set(index, { isExact: false, byName: false })
    }
    // Then those whose name holds all that's typed, as "lot a" is in "Lot A: Section 2", which a name a letter off
    // ("Lot S") mustn't outrank
    for (const { index, name } of fuzzy)
      if (keyOf(name).includes(key))
        add(index)
    // Then those a letter off what's typed, which the fuzzy search misses in a name as short as "MUB"
    if (key.length >= NEAR_KEY)
      for (const [other, indexes] of byKey)
        if (isOneOff(key, other))
          for (const index of indexes.keys())
            add(index)
    for (const { index } of fuzzy)
      add(index)
    return [...found].map(([index, how]) => ({ index, ...how }))
  }
}

/** Of some things, those found by what's typed, by any of their names, best first, as `createNameSearch` finds them */
export const findByName = <T,>(things: readonly T[], namesOf: (thing: T) => readonly string[], typed: string) =>
  createNameSearch(things.map(namesOf))(typed).map(({ index }) => things[index])

/**
 * Searches some places, each name once, as it's said, and each by its aliases, by its name. Of the places sharing a
 * name, the one nearest `near` is kept, so a chain's branch in town is found rather than its branch in the next; and a
 * name written another way, as "Parking and Transit Center" is "Parking & Transit Center", is one name, the other
 * written ways the kept place's aliases
 */
export const createPlaceSearch = (places: readonly Place[], near: Point, aliases: ReadonlyMap<string, readonly string[]> = new Map()) => {
  const byKey = new Map<string, { place: Place, names: Set<string> }>()
  for (const place of places) {
    const key = keyOf(place.name)
    const kept = byKey.get(key)
    const names = (kept?.names ?? new Set()).add(place.name)
    for (const alias of aliases.get(place.name) ?? [])
      names.add(alias)
    byKey.set(key, { place: !kept || distance(place, near) < distance(kept.place, near) ? place : kept.place, names })
  }
  const unique = [...byKey.values()].map(({ place }) => place)
  const search = createNameSearch([...byKey.values()].map(({ place, names }) => [place.name, ...[...names].filter(name => name !== place.name)]))

  /**
   * The places a search finds, best first, and those named exactly as searched before all, by name before by an
   * alias, nearest first. A better match comes first unless another is much nearer or much more often chosen
   */
  return (query: string, { near: from = near, uses = () => 0 }: Ranking = {}): Place[] => {
    const found = search(query)
    const rank = (index: number, isExact: boolean, byName: boolean, i: number) =>
      (isExact ? byName ? EXACT : EXACT / 2 : MATCH * i / found.length) + PER_KM * distance(unique[index], from) / 1000 - PER_DOUBLE * Math.log2(1 + uses(unique[index]))
    return found
      .map(({ index, isExact, byName }, i) => ({ index, rank: rank(index, isExact, byName, i) }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, LIMIT)
      .map(({ index }) => unique[index])
  }
}
