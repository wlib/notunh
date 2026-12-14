import { test, expect } from "vitest"
import fc from "fast-check"
import { readFile } from "node:fs/promises"
import * as v from "valibot"
import { createNameSearch, createPlaceSearch } from "../../src/places/search.mts"
import { Gazetteer } from "../../src/places/gazetteer.mts"
import type { Places } from "../../src/places/buildings.mts"
import { CAMPUS } from "../../src/places/durham.mts"
import { NICKNAMES, otherNames } from "../../src/social/aliases.mts"
import { type FeedData, boardableStops } from "../../src/transit/feed.mts"

const CENTER = { lat: 43.135, lon: -70.93 }

const place = (name: string, lat = 43.135) => ({ lat, lon: -70.93, name })

const searchOf = (places: { lat: number, lon: number, name: string }[]) =>
  createPlaceSearch(places, CENTER)

const names = (places: { name: string }[]) =>
  places.map(({ name }) => name)

test("a place named exactly as searched comes first, before longer names starting the same", () => {
  const search = searchOf(["Hamilton Smith Hall Annex", "Smith Hall", "Hamilton Smith Hall"].map(name => place(name)))
  expect(names(search("hamilton smith hall"))).toEqual(["Hamilton Smith Hall", "Hamilton Smith Hall Annex"])
  expect(names(search("Smith Hall"))[0]).toBe("Smith Hall")
})

test("each name is found once, as the place by it nearest the middle of town, whichever is listed first", () => {
  const far = place("Aroma Joe's", 43.08)
  const near = place("Aroma Joe's", 43.1352)
  expect(searchOf([far, near])("aroma joe")).toEqual([near])
  expect(searchOf([near, far])("aroma joe")).toEqual([near])
  expect(searchOf([near, far])(" ")).toEqual([])
})

// Names of a few made-up words, distinct, as "Dorvane Hall", though never starting with a doubled letter, as uFuzzy
// looks past a word's first letter only where the next differs, to find "Test" in "ManifestTest" rather than "tTest"
const word = fc.stringMatching(/^[A-Z][a-z]{5,9}$/).filter(word => word[0].toLowerCase() !== word[1])
const someNames = fc.uniqueArray(fc.array(word, { minLength: 1, maxLength: 3 }).map(words => words.join(" ")), {
  minLength: 1,
  maxLength: 12,
  comparator: (a, b) => a.toLowerCase() === b.toLowerCase()
})

// Each alias a made-up word of its own, unlike any name, which the first place may go by
const aliases = fc.uniqueArray(word.map(word => word + "x"), { maxLength: 3, comparator: (a, b) => a.toLowerCase() === b.toLowerCase() })

// A search of a dozen names costs a millisecond or two, so fewer runs than usual
test("every place is found first by its own name or any of its aliases, in any case", () =>
  fc.assert(fc.property(someNames, aliases, fc.boolean(), (all, aliases, isLower) => {
    const search = createPlaceSearch(all.map(name => place(name)), CENTER, new Map([[all[0], aliases]]))
    const typed = (name: string) => isLower ? name.toLowerCase() : name.toUpperCase()
    for (const name of all)
      expect(names(search(typed(name)))[0]).toBe(name)
    for (const alias of aliases)
      expect(names(search(typed(alias)))[0]).toBe(all[0])
  }), { numRuns: 40 })
)

test("a place is found by the start of its name with a typo in it", () =>
  fc.assert(fc.property(
    someNames.chain(all => fc.record({
      all:   fc.constant(all),
      name:  fc.constantFrom(...all),
      typo:  fc.nat(),
      kind:  fc.constantFrom("swap", "drop", "change"),
      extra: fc.integer({ min: 0, max: 2 })
    })),
    ({ all, name, typo, kind, extra }) => {
      // Some of its first word, typed with one slip after the first letter, as "Dovrane" or "Dorane" or "Doxvane"
      const start = name.split(" ")[0].slice(0, 5 + extra).toLowerCase()
      const at = 1 + typo % (start.length - 2)
      const typed =
        kind === "swap" ? start.slice(0, at) + start[at + 1] + start[at] + start.slice(at + 2) :
        kind === "drop" ? start.slice(0, at) + start.slice(at + 1) :
                          start.slice(0, at) + (start[at] === "x" ? "q" : "x") + start.slice(at + 1)
      const search = searchOf(all.map(name => place(name)))
      expect(names(search(typed))).toContain(name)
    }
  ))
)

test("of places matching alike, the nearer comes first, and the more often chosen", () => {
  const far = place("Dorvane Hall", 43.2)
  const near = place("Dorvane Hill", 43.136)
  const search = searchOf([far, near])
  expect(names(search("dorvane", { near: CENTER }))).toEqual(["Dorvane Hill", "Dorvane Hall"])
  expect(names(search("dorvane", { near: far }))).toEqual(["Dorvane Hall", "Dorvane Hill"])
  const nearby = searchOf([place("Dorvane Hall"), place("Dorvane Hill")])
  const often = (chosen: string) => ({ uses: ({ name }: { name: string }) => name === chosen ? 8 : 0 })
  expect(names(nearby("dorvane", often("Dorvane Hill")))).toEqual(["Dorvane Hill", "Dorvane Hall"])
  expect(names(nearby("dorvane", often("Dorvane Hall")))).toEqual(["Dorvane Hall", "Dorvane Hill"])
})

test("a place named exactly as searched comes first however far or seldom chosen", () =>
  fc.assert(fc.property(
    someNames.chain(all => fc.record({
      all:  fc.constant(all),
      name: fc.constantFrom(...all),
      lats: fc.array(fc.double({ min: 42, max: 44, noNaN: true }), { minLength: all.length, maxLength: all.length }),
      uses: fc.array(fc.nat(1000), { minLength: all.length, maxLength: all.length })
    })),
    ({ all, name, lats, uses }) => {
      const search = searchOf(all.map((name, i) => place(name, lats[i])))
      const ranking = { near: CENTER, uses: ({ name: other }: { name: string }) => other === name ? 0 : uses[all.indexOf(other)] }
      expect(names(search(name, ranking))[0]).toBe(name)
    }
  ))
)


test("a place is found once however many of its names match", () => {
  const search = createPlaceSearch([place("Sigma Chi"), place("Sigma Beta")], CENTER, new Map([["Sigma Chi", ["ΣΧ", "Sig Chi"]]]))
  expect(names(search("sig"))).toEqual(["Sigma Chi", "Sigma Beta"])
  expect(names(search("ΣΧ"))).toEqual(["Sigma Chi"])
})

test("a name typed exactly is found first with any case, spacing or punctuation, however short among longer ones", () =>
  fc.assert(fc.property(someNames, fc.constantFrom("", " ", "-", "."), (all, gap) => {
    // A short name of a few capitals, as people call a building by its initials
    const short = all.map(name => name.split(" ").map(word => word[0]).join(""))
    const search = createPlaceSearch(all.map(name => place(name)), CENTER, new Map([[all[0], [short[0]]]]))
    const typed = short[0].toLowerCase().split("").join(gap)
    expect(names(search(typed))[0]).toBe(all[0])
  }), { numRuns: 40 })
)

test("a place's own name typed exactly comes before another's alias that's the same, however much nearer that is", () =>
  fc.assert(fc.property(fc.double({ min: 0.001, max: 0.05, noNaN: true }), fc.double({ min: 0.001, max: 0.05, noNaN: true }), (farther, nearer) => {
    const named = { name: "Public Television", lat: CENTER.lat + Math.max(farther, nearer), lon: CENTER.lon }
    const nicknamed = { name: "Broadcast Center", lat: CENTER.lat + Math.min(farther, nearer), lon: CENTER.lon }
    const search = createPlaceSearch([nicknamed, named], CENTER, new Map([["Broadcast Center", ["Public Television"]]]))
    expect(search("public television").map(({ name }) => name)).toEqual(["Public Television", "Broadcast Center"])
    expect(search("broadcast center")[0].name).toBe("Broadcast Center")
  }))
)

//#region The build's own places, as the map's search has them (src/map/state/data.mts)

const { places: gazetteer } = v.parse(Gazetteer, JSON.parse(await readFile(new URL("../fixtures/data/src/map/gazetteer.json", import.meta.url), "utf8")))
const feed: FeedData = JSON.parse(await readFile(new URL("../fixtures/data/src/map/gtfs.json", import.meta.url), "utf8"))
const { buildings }: Places = JSON.parse(await readFile(new URL("../../src/map/places.json", import.meta.url), "utf8"))

/** A stop no fixture has, where a chain in the next town is named for the shop it's by */
const DUNKIN_STOP = { lat: 43.0717, lon: -70.7626, name: "Islington Street @ Dunkin Donuts" }

/** Every place the map's search has, in its order: laundry and dining, the stops buses pick up at, then the gazetteer */
const everywhere = [
  ...buildings.map(({ lat, lon, name }) => ({ lat, lon, name })),
  ...feed.stops.filter((_, i) => boardableStops(feed).has(i)).map(({ lat, lon, name }) => ({ lat, lon, name })),
  DUNKIN_STOP,
  ...gazetteer.map(({ name, at: [lon, lat] }) => ({ lat, lon, name }))
]
const searchEverywhere = createPlaceSearch(everywhere, CAMPUS, otherNames(everywhere.map(({ name }) => name), Object.entries(NICKNAMES)))

/** What's typed, the place that should come first, and the bug it doesn't for today, where there is one */
const FIRST: [typed: string, first: string, known?: string][] = [
  ["kingsbury hall",        "Kingsbury Hall"],
  ["KINGSBURY",             "Kingsbury Hall"],
  ["mub",                   "Memorial Union Building"],
  ["t-hall",                "Thompson Hall"],
  ["hoco",                  "Holloway Commons"],
  ["philly",                "Philbrook Hall"],
  ["dimond",                "Dimond Library"],
  ["libary",                "Dimond Library"],
  ["town & campus",         "Town & Campus"],
  ["Town and Campus",       "Town & Campus"],
  ["Mubb",                  "Memorial Union Building"],
  ["gym",                   "Hamel Rec Center"],
  ["main st holloway",      "Main Street @ Holloway Commons"],
  ["dunkin donuts",         "Dunkin'"]
]

for (const [typed, first, known] of FIRST)
  (known ? test.fails : test)(`${known ? `[${known}] ` : ""}"${typed}" finds ${first} first`, () => {
    expect(everywhere.some(({ name }) => name === first), `the fixtures have ${first}`).toBe(true)
    expect(names(searchEverywhere(typed))[0]).toBe(first)
  })

// As said, since a name written two ways is one place, by whichever of them is nearer the middle of town (SRCH-09)
test("every place the build names finds itself first by its own name, in either case, and each name is listed once", () => {
  for (const { name } of everywhere) {
    const found = names(searchEverywhere(name))
    expect(spoken(found[0]), name).toBe(spoken(name))
    expect(spoken(names(searchEverywhere(name.toLowerCase()))[0]), name).toBe(spoken(name))
    expect(new Set(found).size, name).toBe(found.length)
  }
})

test("every other name the build's places go by finds its place first, unless it's another place's own name", () => {
  const own = new Set(everywhere.map(({ name }) => keyed(name)))
  for (const [name, aliases] of otherNames(everywhere.map(({ name }) => name), Object.entries(NICKNAMES)))
    for (const alias of aliases.filter(alias => !own.has(keyed(alias))))
      expect(names(searchEverywhere(alias))[0], alias).toBe(name)
})

/** A name as an exact match compares it, case, spaces, and punctuation aside */
function keyed(name: string) {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
}

/** A name as a person would say it: "&" as "and", and without punctuation */
const spoken = (name: string) =>
  name.toLowerCase().replaceAll("&", " and ").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim()

test("[SRCH-09] places within 50 m of each other whose names differ only by \"&\" and \"and\" or punctuation are listed once", () =>
  fc.assert(fc.property(
    someNames.chain(all => fc.record({ all: fc.constant(all), name: fc.constantFrom(...all) })),
    fc.constantFrom(" & ", " and "),
    fc.double({ min: 0, max: 0.0004, noNaN: true }),
    ({ all, name }, joiner, north) => {
      // One place under two names a few steps apart, as OpenStreetMap has the Parking & Transit Center twice
      const twins = [`${name} & Sons`, `${name} and Sons`]
      const search = searchOf([...all.map(name => place(name)), place(twins[0]), place(twins[1], 43.135 + north)])
      const found = names(search(`${name}${joiner}Sons`)).filter(found => spoken(found) === spoken(twins[0]))
      expect(found).toHaveLength(1)
    }
  ), { numRuns: 40 })
)

test("[SRCH-09] the build's places are listed once each as said aloud, the Parking & Transit Center among them", () => {
  for (const { name } of everywhere) {
    const said = names(searchEverywhere(name)).map(spoken)
    expect(new Set(said).size, name).toBe(said.length)
  }
})

//#endregion

//#region Words typed loosely, as events, programs, and clubs should be found by (SRCH-04)

/** A title's words with one of them mistyped by one letter, after its first: swapped, dropped, or changed */
const mistyped = (title: string, which: number, at: number, kind: "swap" | "drop" | "change") => {
  const words = title.toLowerCase().split(" ")
  const i = which % words.length
  const word = words[i]
  const j = 1 + at % (word.length - 2)
  words[i] =
    kind === "swap" ? word.slice(0, j) + word[j + 1] + word[j] + word.slice(j + 2) :
    kind === "drop" ? word.slice(0, j) + word.slice(j + 1) :
                      word.slice(0, j) + (word[j] === "x" ? "q" : "x") + word.slice(j + 1)
  return words.join(" ")
}

test("the shared name search finds a title by its words with one letter of one mistyped, and without its apostrophes", () =>
  fc.assert(fc.property(someNames, fc.nat(), fc.nat(), fc.nat(), fc.constantFrom("swap" as const, "drop" as const, "change" as const), (titles, pick, which, at, kind) => {
    const search = createNameSearch(titles.map(title => [title]))
    const title = titles[pick % titles.length]
    expect(search(mistyped(title, which, at, kind)).map(({ index }) => titles[index])).toContain(title)
  }), { numRuns: 60 })
)

test("a name holding all that's typed comes before one a letter off it, as \"lot a\" finds Lot A's sections before Lot S", () =>
  fc.assert(fc.property(fc.stringMatching(/^[a-z]{3,6}$/), fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), fc.stringMatching(/^[A-Z][a-z]{2,8}$/), (word, letter, rest) => {
    const other = letter === "z" ? "y" : "z"
    const holding = `${word} ${letter}: ${rest}`
    const off = `${word} ${other}`
    const search = createNameSearch([[off], [holding]])
    expect(search(`${word} ${letter}`).map(({ index }) => index)).toEqual([1, 0])
  }), { numRuns: 60 })
)

/** What's typed and the title it should find, from the ledger */
const LOOSE: [typed: string, title: string][] = [
  ["cyclng",              "Cycling"],
  ["womens basketball",   "Women's Basketball vs Brown"],
  ["womens basketbal",    "Women's Basketball vs Brown"],
  ["skate prty",          "Community Skate Party"],
  ["clockd out",          "Clocked Out"],
  ["dance crew practise", "Wildcat Dance Crew: Practice"]
]

test("the shared name search finds each title the ledger's loose typing means", () => {
  const search = createNameSearch(LOOSE.map(([, title]) => [title]))
  const missed = LOOSE.filter(([typed, title]) => !search(typed).some(({ index }) => LOOSE[index][1] === title)).map(([typed]) => typed)
  expect(missed).toEqual([])
})

//#endregion
