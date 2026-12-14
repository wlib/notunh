// The home's search on a phone, against the build's own places, courses, programs, and parking, its events as of now,
// and Photon answered here: Enter opens the first row drawn, whatever group it's in, and never a place further off
// that came after it; a word that names a part of the app leads with it; common words find what they mean; events and
// programs are found through a typo or a dropped apostrophe; a building Photon names is the map's own place; a
// failed lookup and an empty search each say so; Escape keeps the field's focus; Back from any row returns to what
// was typed; a chapter's nickname finds it first; and the fields leave what's typed alone

import { open } from "../fixture.mts"
import { CHAPTERS, isPlaced } from "../../../src/places/chapters.mts"
import { search, sheet, thing } from "../support/app.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { routeAllEvents, things } from "../support/data.mts"
import { PLACES, featureOf, found, routePhoton, type } from "./srch.support.mts"

test.use({ ...phone, serviceWorkers: "block" })

const { place, room, area, event, program, section } = things

/** A name as it's typed in a hurry: lowercase, its first words, without punctuation */
const sloppy = (name: string, words = 3) =>
  name.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, words).join(" ")

/** A text with one letter dropped from the middle of its longest word, as a thumb misses one */
const mistyped = (text: string) => {
  const longest = text.split(" ").reduce((a, b) => b.length > a.length ? b : a)
  return text.replace(longest, longest.slice(0, longest.length >> 1) + longest.slice((longest.length >> 1) + 1))
}

test.beforeEach(async ({ page, fixture }) => {
  await routeAllEvents(page)
  await open(page, fixture.origin)
})

//#region Enter (SRCH-01)

/** What's typed, and the group whose row is drawn first for it, by what the build has of each */
const ENTERED: [what: string, typed: string | undefined, group: string | RegExp][] = [
  ["a room by its name",       room.ordinary && room.ordinary.name.toLowerCase(),                  /^Rooms/],
  ["a section by its title",   section.ordinary && sloppy(section.ordinary.name),                  "Sections"],
  ["an event by its title",    event.ordinary && sloppy(event.ordinary.name),                      "Events"],
  // Sports, or what's above it in a build with more: any group but the places, which Enter takes today
  ["the teams' scores",        "scores",                                                           /^(?!Places$)/]
]

for (const [what, typed, group] of ENTERED)
  test(`[SRCH-01] Enter on ${what} opens the first row drawn, as a tap on it does`, async ({ page, fixture }) => {
    test.skip(!typed, `the build has nothing to find as ${what}`)
    const { first, groupOf, open: tap } = found(page)
    await type(page, typed!)
    await expect(first).toBeVisible()
    await expect.poll(() => groupOf()).toMatch(group)
    const row = await first.innerText()
    await tap()
    await expect(page).not.toHaveURL(`${fixture.origin}/map/`)
    const opened = page.url()

    // Back in the search, the same typed again, and Enter in place of the tap
    await sheet(page).back.click()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await type(page, typed!)
    await expect(first).toHaveText(row, { useInnerText: true })
    await search(page).enter()
    await expect(page).toHaveURL(opened, { timeout: 3000 })
  })

test("[SRCH-01] Enter never plans a trip to a place further off that's drawn under the first row", async ({ page, fixture }) => {
  test.skip(!event.ordinary, "the build has no event to find")
  // Its whole title, which few places share words with, so Photon's asked too
  const typed = sloppy(event.ordinary!.name, Infinity)
  await routePhoton(page, [featureOf("Bellamy Salvage Depot", "Dover", [-70.9, 43.2])])
  const { groupOf, further } = found(page)
  await type(page, typed)
  await expect(further).toHaveText(["Bellamy Salvage Depot, Dover"])
  await expect.poll(() => groupOf()).toBe("Events")
  await search(page).enter()
  await expect(page).not.toHaveURL(`${fixture.origin}/map/directions`)
  await expect(page).toHaveURL(fixture.origin + event.ordinary!.path, { timeout: 3000 })
})

test("[SRCH-01] the search's field points at a row that exists, or at none when nothing's found", async ({ page }) => {
  const { field } = search(page)
  await type(page, place.ordinary!.name)
  await expect(search(page).option(place.ordinary!.name).first()).toBeVisible()
  const pointed = () => field.evaluate(input => {
    const id = input.getAttribute("aria-activedescendant")
    return id === null || document.getElementById(id) !== null
  })
  expect(await pointed()).toBe(true)
  await type(page, "xyzzyq")
  await expect(found(page).rows).toHaveCount(0)
  expect(await pointed()).toBe(true)
})

test("[G-40] Enter on a place opens its page, the first row drawn, and the arrow keys move the row Enter takes", async ({ page, fixture }) => {
  const { field, options } = search(page)
  await type(page, place.ordinary!.name)
  await expect(options.first()).toHaveText(place.ordinary!.name)
  await expect(options.first()).toHaveAttribute("aria-selected", "true")
  expect(await field.getAttribute("aria-activedescendant")).toBe(await options.first().getAttribute("id"))
  // The agenda under the search is out of reach while it's searched
  const agenda = page.getByRole("heading", { name: "Coming up", includeHidden: true })
  expect(await agenda.evaluate(heading => heading.closest("[inert][aria-hidden=true]") !== null)).toBe(true)
  if (await options.count() > 1) {
    await field.press("ArrowDown")
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true")
    expect(await field.getAttribute("aria-activedescendant")).toBe(await options.nth(1).getAttribute("id"))
    await field.press("ArrowUp")
  }
  await search(page).enter()
  await expect(page).toHaveURL(fixture.origin + place.ordinary!.path)
  await expect(thing(page).heading).toHaveText(place.ordinary!.name)
})

//#endregion

//#region What comes first (SRCH-02, SRCH-12)

/** What's typed, the group that should lead for it, and a word of its first row */
const LEADS: [typed: string, group: string, row: RegExp, known: string][] = [
  ["parking",          "Parking",  /^Parking/,                    "SRCH-02"],
  ["park",             "Parking",  /^Parking/,                    "SRCH-02"],
  ["dining",           "Dining",   /./,                           "SRCH-02"],
  ["food",             "Dining",   /./,                           "SRCH-02"],
  ["lunch",            "Dining",   /./,                           "SRCH-02"]
]

for (const [typed, group, row, known] of LEADS)
  test(`[${known}] "${typed}" leads with ${group}`, async ({ page }) => {
    const { first, groupOf, group: rowsOf } = found(page)
    await type(page, typed)
    // The group is found at all, which is as far as today goes
    await expect(rowsOf(group).first()).toHaveText(row, { useInnerText: true })
    await expect.poll(() => groupOf(), { timeout: 3000 }).toBe(group)
    await expect(first).toHaveText(row, { useInnerText: true })
  })

test("a parking area and a program are each found by name, in their own groups, the program first where no place shares its words", async ({ page }) => {
  test.skip(!area.odd || !program.ordinary, "the build lacks a parking area or a program")
  const { first, group } = found(page)
  await type(page, area.odd!.name.toLowerCase())
  await expect(group("Parking").first()).toContainText(area.odd!.name)
  await type(page, program.ordinary!.name.toLowerCase())
  await expect(group("Programs").filter({ hasText: program.ordinary!.name }).first()).toBeVisible()
  if (await search(page).options.count() === 0)
    await expect(first).toContainText(program.ordinary!.name)
})

const unplaced = CHAPTERS.filter(chapter => !isPlaced(chapter))
/** A chapter with no house on the map whose name has a word that a place's name has too, as Beta Theta Pi and Sigma Beta */
const nicknamed = unplaced.find(({ name }) => name === "Beta Theta Pi") ?? unplaced[0]

test("[SRCH-12] a chapter's own nickname finds it first, though it has no house on the map", async ({ page }) => {
  test.skip(!nicknamed, "every chapter has a house on the map")
  const nickname = nicknamed.name.split(" ")[0]
  const { first, group } = found(page)
  await type(page, nickname)
  await expect(group("Fraternities and sororities").first()).toContainText(nicknamed.name)
  // Something else is drawn above it today, which is the bug; with nothing above it, it's first already
  await expect(first).toContainText(nicknamed.name, { timeout: 3000 })
})

//#endregion

//#region Words people use (SRCH-03, SRCH-04, SRCH-05)

/** What's typed, and the group and row that should be among what's found */
const MEANT: [typed: string, group: string | RegExp, row: string | RegExp][] = [
  ["cafeteria",      "Dining",        /./],
  ["hungry",         "Dining",        /./],
  ["laundry",        /./,             /^Laundry\b/],
  ["washer",         /./,             /^Laundry\b/],
  ["bus",            /./,             /^Buses\b/],
  ["next bus",       /./,             /^Buses\b/],
  ["Town and Campus", PLACES,         "Town & Campus"],
  ["Mubb",           PLACES,          "Memorial Union Building"],
  ["gym",            PLACES,          "Hamel Rec Center"]
]

for (const [typed, group, row] of MEANT)
  test(`[SRCH-03] "${typed}" finds ${typeof row === "string" ? row : typeof group === "string" ? group : "the page it means"}`, async ({ page }) => {
    const { rows, groupOf } = found(page)
    await type(page, typed)
    const meant = rows.filter({ hasText: row })
    await expect(async () => {
      const groups = await Promise.all((await meant.all()).map(row => groupOf(row)))
      expect(groups.some(label => typeof group === "string" ? label === group : group.test(label))).toBe(true)
    }).toPass({ timeout: 3000 })
  })

test("a common word the search knows finds its part of the app: dining's halls, parking, and the teams' scores", async ({ page }) => {
  const { group } = found(page)
  await type(page, "dinner")
  await expect(group("Dining").first()).toBeVisible()
  await type(page, "parking")
  await expect(group("Parking").first()).toHaveText(/^Parking/, { useInnerText: true })
  await type(page, "scores")
  await expect(group("Sports").last()).toHaveText(/^All scores/, { useInnerText: true })
})

/** What's found through loose typing: an event by its title a letter short, and without its apostrophes, and a program */
const LOOSE: [what: string, typed: string | undefined, group: string, title: string | undefined][] = [
  // Events by their whole titles, as the first few words may be every game of a season's, of which a few are listed
  ["an event through a typo",              event.ordinary && mistyped(sloppy(event.ordinary.name, Infinity)), "Events", event.ordinary?.name],
  ["an event without its apostrophe",      event.odd?.name.includes("'") ? sloppy(event.odd.name, Infinity) : undefined, "Events", event.odd?.name],
  ["a program through a typo",             program.ordinary && mistyped(program.ordinary.name.toLowerCase()), "Programs", program.ordinary?.name]
]

for (const [what, typed, group, title] of LOOSE)
  test(`[SRCH-04] search finds ${what}`, async ({ page }) => {
    test.skip(!typed, `the build has nothing to find as ${what}`)
    const { group: rowsOf } = found(page)
    // Typed rightly it's found, so what's missing below is the typo's
    await type(page, title!.toLowerCase())
    await expect(rowsOf(group).filter({ hasText: title! }).first()).toBeVisible()
    await type(page, typed!)
    await expect(rowsOf(group).filter({ hasText: title! }).first()).toBeVisible({ timeout: 3000 })
  })

test("[SRCH-05] a building of the map's that Photon names opens its own page, not Directions to an address", async ({ page, fixture }) => {
  test.skip(!place.odd, "the build has no building")
  // The building's name cut short, as "rosemary apts" is of Rosemary Lane Apartments, which only Photon finds
  const [first, ...rest] = place.odd!.name.split(" ")
  const typed = `${first} ${rest.map(word => word.slice(0, 2)).join(" ")} 1`.toLowerCase()
  const [lon, lat] = place.odd!.at!
  await routePhoton(page, [featureOf(place.odd!.name, "Durham", [lon, lat])])
  await type(page, typed)
  // Listed as the map's own place, by its own name, and not again further off as Photon's address
  await expect(search(page).option(place.odd!.name)).toBeVisible()
  await expect(search(page).options).toHaveCount(1)
  await search(page).enter()
  await expect(page).toHaveURL(fixture.origin + place.odd!.path, { timeout: 3000 })
})

for (const city of ["Dover", ""])
  test(`Photon keeps a distant namesake as a destination ${city ? "with a city" : "without a city"}`, async ({ page, fixture }) => {
    test.skip(!place.odd, "the build has no building")
    const name = place.odd!.name
    await routePhoton(page, [featureOf(name, city, [-70.9, 43.2])])
    await type(page, "123 Example Boulevard Dover")
    const { further } = found(page)
    await expect(further).toHaveText([city ? `${name}, ${city}` : name])
    await further.click()
    await expect(page).toHaveURL(fixture.origin + "/map/directions")
  })

//#endregion

//#region What search says of itself (SRCH-06, SRCH-08, G-24)

test("[SRCH-06] an address Photon can't look up says so, in place of an empty list", async ({ page }) => {
  const photon = await routePhoton(page, route => route.fulfill({ status: 500, body: "down" }))
  await type(page, "12 Madbury Rd")
  await expect.poll(photon.fired).toBeGreaterThan(0)
  await expect(found(page).rows).toHaveCount(0)
  await expect(found(page).said.filter({ hasText: /couldn.t|can.t|unavailable/i })).toBeVisible({ timeout: 3000 })
})

test("an address Photon finds is listed further off, and opens Directions there", async ({ page, fixture }) => {
  await routePhoton(page, [{ type: "Feature", geometry: { type: "Point", coordinates: [-70.9262, 43.1362] }, properties: { housenumber: "12", street: "Madbury Road", city: "Durham" } }])
  await type(page, "12 Madbury Rd")
  await expect(found(page).further).toHaveText(["12 Madbury Road, Durham"])
  await search(page).enter()
  await expect(page).toHaveURL(`${fixture.origin}/map/directions`)
})

test("[SRCH-08] a search that finds nothing says so", async ({ page }) => {
  await type(page, "xyzzyq")
  await expect(found(page).rows).toHaveCount(0)
  await expect(found(page).said.or(sheet(page).panel.getByText(/^(No|Nothing)\b.*(match|found|results)/i)).first()).toBeVisible({ timeout: 3000 })
})

test("[G-24] Photon's answer for what was typed before never shows under what's typed now", async ({ page }) => {
  let late: (() => Promise<void>) | undefined
  const photon = await routePhoton(page, route => {
    late = () => route.fulfill({ json: { type: "FeatureCollection", features: [featureOf("Late Arrival Lodge", "Dover", [-70.9, 43.2])] } }).catch(() => {})
  })
  await type(page, "12 Madbury Rd")
  await expect.poll(photon.fired).toBe(1)
  await type(page, place.ordinary!.name)
  await expect(search(page).option(place.ordinary!.name).first()).toBeVisible()
  await late!()
  // Two frames on, anything the answer would draw is drawn
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(found(page).rows.filter({ hasText: "Late Arrival Lodge" })).toHaveCount(0)
  await expect(search(page).option(place.ordinary!.name).first()).toBeVisible()
})

//#endregion

//#region Keys, Back, and the fields themselves (SRCH-07, SRCH-10, SRCH-13, G-35)

test("[SRCH-07] Escape clears the search and puts its results away, and the field keeps the focus", async ({ page }) => {
  const { field } = search(page)
  await field.focus()
  await type(page, place.ordinary!.name.slice(0, 5))
  await expect(found(page).first).toBeVisible()
  await field.press("Escape")
  await expect(field).toHaveValue("")
  await expect(search(page).options).toHaveCount(0)
  await expect(field).toBeFocused({ timeout: 3000 })
})

test("[G-35] Back from a place found by search says Search, and returns to it as typed, with its results", async ({ page, fixture }) => {
  const typed = sloppy(place.ordinary!.name)
  await type(page, typed)
  await search(page).pick(place.ordinary!.name)
  await expect(page).toHaveURL(fixture.origin + place.ordinary!.path)
  await expect(sheet(page).back).toHaveAccessibleName("Back to Search")
  await sheet(page).back.click()
  await expect(page).toHaveURL(`${fixture.origin}/map/`)
  await expect(search(page).field).toHaveValue(typed)
  await expect(search(page).option(place.ordinary!.name).first()).toBeVisible()
  // And by the browser's own Back, as a swipe from the edge is
  await search(page).pick(place.ordinary!.name)
  await expect(page).toHaveURL(fixture.origin + place.ordinary!.path)
  await page.goBack()
  await expect(page).toHaveURL(`${fixture.origin}/map/`)
  await expect(search(page).field).toHaveValue(typed)
})

/** The rows that aren't places, each found by a name of the build's and opened by a tap */
const BACKED: [what: string, typed: string | undefined, group: string | RegExp, path: string | undefined][] = [
  ["a parking area", area.odd?.name.toLowerCase(),      "Parking", area.odd?.path],
  ["a room",         room.ordinary?.name.toLowerCase(), /^Rooms/,  undefined]
]

for (const [what, typed, group, path] of BACKED)
  test(`[SRCH-10] Back from ${what} found by search returns to the search as typed`, async ({ page, fixture }) => {
    test.skip(!typed, `the build has no such thing as ${what}`)
    const { group: rowsOf, open: tap } = found(page)
    await type(page, typed!)
    await tap(rowsOf(group).first())
    if (path)
      await expect(page).toHaveURL(fixture.origin + path)
    await expect(page).not.toHaveURL(`${fixture.origin}/map/`)
    await expect(sheet(page).back).toHaveAccessibleName("Back to Search")
    // The browser's own Back, as a swipe from the edge is
    await page.goBack()
    await expect(page).toHaveURL(`${fixture.origin}/map/`)
    await expect(search(page).field).toBeVisible()
    await expect(search(page).field).toHaveValue(typed!, { timeout: 3000 })
  })

test("[SRCH-13] the search fields leave what's typed as typed: no autocorrect, no capitals, no spellcheck", async ({ persistentContext, fixture }) => {
  // Two pages, so in a context that keeps what the first wrote, as a phone does
  const page = persistentContext.pages()[0]
  const kept = (field: ReturnType<typeof page.getByPlaceholder>) =>
    field.evaluate(input => ["autocorrect", "autocapitalize", "spellcheck"].map(name => input.getAttribute(name)))
  await open(page, fixture.origin)
  // The field is a search, with nothing of the browser's own filled in
  await expect(search(page).field).toHaveAttribute("autocomplete", "off")
  const map = await kept(search(page).field)
  await page.goto(`${fixture.origin}/dining/`)
  const dining = page.getByPlaceholder("Search for a food or ingredient")
  await expect(dining).toBeVisible()
  expect({ map, dining: await kept(dining) }).toEqual({ map: ["off", "off", "false"], dining: ["off", "off", "false"] })
})

//#endregion

