// The map and its pages by keyboard, by screen reader, in forced colors, in either theme, and with odd lengths of text:
// where focus goes as pages open and close, what search does with the arrow keys and Escape, the grabber,
// the colors' contrast, and names too long for a phone. The checks of every kind of page are grids/a11y.browser.mts'

import { readFileSync } from "node:fs"
import { join } from "node:path"
import Color from "colorjs.io"
import type { Locator, Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { expect, phone, skewClock, test } from "../support/contexts.mts"
import { directions, search, sheet, thing, you } from "../support/app.mts"
import { mapReady, sheetOf } from "../support/camera.mts"
import { build, hasTiles, listedEvent as listed, menuDay, menuDayFiles, menus, shiftedEvents, shiftedRoom, things } from "../support/data.mts"
import { anAddress } from "./sync.support.mts"
import { newPin, someone, timesFrom, workerNow } from "./pin.support.mts"
import { ROOMS } from "../../../src/laundry/rooms.mts"
import { slug } from "../../../src/shared/slug.mts"
import { HOUR, addDays, atClock, localDay } from "../../../src/shared/time.mts"
import { pinPath } from "../../../src/social/event.mts"

test.use({ ...phone, serviceWorkers: "block" })

const place = things.place.ordinary

/** What has focus, as a line that says what it is: its role or tag, and its name or text */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement
    if (!element || element === document.body)
      return "body"
    return `${element.getAttribute("role") ?? element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40)}"`
  })

/** Whether focus is within an element */
const hasFocusIn = (locator: Locator) =>
  locator.evaluate(element => element.contains(document.activeElement) && document.activeElement !== document.body)

test.describe("focus as pages open and close", () => {
  test("[MAP-03] You, opened from its button, takes focus, and Back gives it to the button again", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    await you(page).open.focus()
    await page.keyboard.press("Enter")
    await expect(you(page).heading).toHaveText("You")
    // What already holds: the page opened by its button, from the keyboard
    await expect.poll(() => focused(page), "focus once You is open").not.toBe("body")
    expect(await hasFocusIn(sheetOf(page))).toBe(true)
    await sheet(page).back.click()
    await expect(you(page).open).toBeFocused()
  })

  test("[MAP-03] a place, chosen from search by the keyboard, takes focus, and Back gives it to the search again", async ({ page, fixture }) => {
    test.skip(!place, "the build has no building")
    await open(page, fixture.origin, "/map/")
    await search(page).field.focus()
    await search(page).type(place!.name)
    await expect(search(page).option(place!.name)).toBeVisible()
    await search(page).enter()
    await expect(thing(page).heading).toHaveText(place!.name)
    await expect.poll(() => focused(page), "focus once the place is open").not.toBe("body")
    expect(await hasFocusIn(sheetOf(page))).toBe(true)
    await thing(page).back.focus()
    await page.keyboard.press("Enter")
    await expect(search(page).field).toBeFocused()
  })

  test("[MAP-03] [G-43] Directions, opened from its button, focuses To, and Back gives focus to the button again", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    await directions(page).open.focus()
    await page.keyboard.press("Enter")
    // What already holds: To has focus as Directions opens
    await expect(directions(page).to).toBeFocused()
    await sheet(page).back.click()
    await expect(directions(page).open).toBeFocused()
  })

  test("[SRCH-07] Escape in search clears it and leaves focus in the field", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    await search(page).field.focus()
    await search(page).type("Kings")
    await expect(search(page).options.first()).toBeVisible()
    await page.keyboard.press("Escape")
    // What already holds: Escape closes the suggestions
    await expect(search(page).options).toHaveCount(0)
    await expect(search(page).field).toBeFocused()
  })

  test("[MAP-04] the first Tab on the map reaches the panel before the map's own controls", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    await expect(search(page).field).toBeVisible()
    await page.keyboard.press("Tab")
    // What already holds: Tab takes focus somewhere on the page
    await expect.poll(() => focused(page)).not.toBe("body")
    expect(await hasFocusIn(sheetOf(page)), `the first stop, ${await focused(page)}`).toBe(true)
  })
})

test.describe("search, the grabber, and the dialogs", () => {
  test("[G-40] the arrow keys move search's active suggestion, and the home under it is inert and hidden while it's searched", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    const parts = sheet(page).panel.getByRole("navigation", { name: "Parts of the page", includeHidden: true })
    await expect(parts).toBeAttached()
    expect(await parts.evaluate(element => element.closest("[inert]") === null)).toBe(true)
    await search(page).field.focus()
    await search(page).type("Hall")
    await expect(search(page).options.nth(1)).toBeVisible()
    await page.keyboard.press("ArrowDown")
    const first = await search(page).field.getAttribute("aria-activedescendant")
    await page.keyboard.press("ArrowDown")
    const second = await search(page).field.getAttribute("aria-activedescendant")
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
    expect(await page.locator(`[id="${second}"]`).getAttribute("role")).toBe("option")
    expect(await parts.evaluate(element => element.closest("[inert]") !== null && element.closest("[aria-hidden=true]") !== null)).toBe(true)
  })

  test("[G-42] the grabber lowers and raises the panel by Enter and by Space, its name saying which it will do", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    const { grabber } = sheet(page)
    await expect(grabber).toHaveAccessibleName("Lower the panel")
    for (const key of ["Enter", "Space"]) {
      await grabber.focus()
      await page.keyboard.press(key)
      await expect(grabber).toHaveAccessibleName("Raise the panel")
      await expect.poll(() => sheet(page).detent()).toBe("lowered")
      await page.keyboard.press(key)
      await expect(grabber).toHaveAccessibleName("Lower the panel")
      await expect.poll(() => sheet(page).detent()).toBe("half")
    }
  })

  test("[G-44] Phone numbers' dispatch line calls the police's own number", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/phones")
    await expect(sheet(page).heading).toHaveText("Phone numbers")
    await expect(sheet(page).panel.locator('a[href="tel:+16038621427"]').first()).toBeVisible()
  })

  test("[G-45] every kind of thing the map draws is reached from the sheet, by search, as well as by its mark", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/")
    const drawn = (["place", "stop", "area", "dining", "chapter"] as const).flatMap(kind => things[kind].ordinary ? [things[kind].ordinary!] : [])
    expect(drawn.length).toBeGreaterThan(0)
    for (const { name } of drawn) {
      await search(page).type(name)
      await expect(sheet(page).panel.getByText(name, { exact: true }).first(), `${name}, found`).toBeVisible()
    }
  })

  test("[G-39] with reduced motion, a place opened from search is shown without the map ever moving", async ({ page, fixture }) => {
    test.skip(!hasTiles || !place, "the build has no map tiles, or no building")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await open(page, fixture.origin, "/map/")
    await mapReady(page)
    // Sampled every frame, as a person would see it move, and not within a jump's own events, which take no frame
    await page.evaluate(() => {
      const map = globalThis.__map!
      Object.assign(window, { __moved: false })
      const sample = () => {
        if (map.isMoving())
          Object.assign(window, { __moved: true })
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await search(page).type(place!.name)
    await search(page).pick(place!.name)
    await expect(thing(page).heading).toHaveText(place!.name)
    await mapReady(page)
    expect(await page.evaluate(() => (window as unknown as { __moved: boolean }).__moved)).toBe(false)
  })
})

test.describe("Send code", () => {
  test.use({ hasWorker: true })

  test("[G-43] once a code is sent, the field for it has focus", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/you")
    await you(page).email.fill(anAddress())
    await you(page).sendCode.click()
    await expect(you(page).code).toBeFocused({ timeout: 15_000 })
  })
})

test.describe("an event's own page", () => {
  test.use({ hasWorker: true })

  test("[A11Y-07] an event's link, with times to pick, has its title as its one level-one heading and no level skipped under it", async ({ page, fixture }) => {
    const now = await workerNow(fixture.origin)
    const pin = await someone(fixture.origin).call("makePin", newPin(now, { times: timesFrom(now + HOUR, 2) }))
    await open(page, fixture.origin, pinPath(pin.id))
    // What already holds: the event and its times are shown
    await expect(page.getByRole("heading", { name: "Mark the times that work" })).toBeVisible()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(pin.title)
    const levels = await page.getByRole("heading").evaluateAll(headings => headings.map(heading => Number(heading.tagName.slice(1))))
    expect(levels).toEqual([1, 2])
    await expect(page.getByRole("main")).toHaveCount(1)
  })
})

test("[A11Y-06] the week's save buttons for an event that's on twice in a day say which time each saves", async ({ page, fixture }) => {
  test.skip(!listed, "the build has no placed event that's no game")
  const day = addDays(localDay(Date.now()), 2)
  const twice = [["10:00", "11:00"], ["14:00", "15:00"]].map(([from, to], i) => ({ ...listed!, id: `${listed!.id}-${i}`, start: atClock(day, from), end: atClock(day, to) }))
  fixture.setJson(build.data.events, { ...shiftedEvents(Date.now(), []), events: twice })
  await open(page, fixture.origin, "/map/week")
  const saves = sheet(page).panel.getByRole("button", { name: new RegExp(`^Save ${listed!.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) })
  // What already holds: each time has its own save button
  await expect(saves).toHaveCount(2)
  const names = await saves.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label") ?? button.textContent))
  expect(new Set(names).size, `the two buttons' names: ${names.join(", ")}`).toBe(2)
})

test.describe("forced colors", () => {
  test("[A11Y-03] in forced colors, a pressed diet chip on dining looks different from one not pressed", async ({ page, fixture, browserName }) => {
    test.skip(browserName !== "chromium", "forced colors are emulated in Chromium alone")
    await page.emulateMedia({ forcedColors: "active" })
    test.skip((menus?.diets.length ?? 0) < 2, "the build's menus have fewer than two diets")
    await open(page, fixture.origin, "/dining/")
    await page.getByText("Diets and allergens").click()
    const [name, otherName] = menus!.diets
    const other = page.getByRole("button", { name: otherName, exact: true, pressed: false })
    await page.getByRole("button", { name, exact: true, pressed: false }).click()
    const chip = page.getByRole("button", { name, exact: true, pressed: true })
    // What already holds: the chip is pressed, as its state says
    await expect(chip).toBeVisible()
    const look = (locator: Locator) =>
      locator.evaluate(element => {
        const style = getComputedStyle(element)
        return [style.borderTopWidth, style.borderTopStyle, style.outlineStyle, style.outlineWidth, style.forcedColorAdjust, style.textDecorationLine].join(" ")
      })
    expect(await look(chip)).not.toBe(await look(other))
  })
})

/** The contrast of an element's text with what's behind it, by WCAG 2.1, its background layers composited */
const contrastOf = async (locator: Locator) => {
  // Every layer from the element down to the page's own, read in Node, where colorjs is
  const { color, layers } = await locator.evaluate(element => {
    const layers: string[] = []
    for (let at: Element | null = element; at; at = at.parentElement)
      layers.push(getComputedStyle(at).backgroundColor)
    return { color: getComputedStyle(element).color, layers }
  })
  const parsed = layers.map(layer => new Color(layer))
  const opaque = parsed.findIndex(layer => layer.alpha === 1)
  let behind = opaque === -1 ? new Color("white") : parsed[opaque]
  for (const layer of parsed.slice(0, opaque === -1 ? undefined : opaque).reverse())
    behind = behind.mix(layer.clone().set("alpha", 1), Number(layer.alpha), { space: "srgb" })
  const text = new Color(color)
  const shown = Number(text.alpha) < 1 ? behind.mix(text.clone().set("alpha", 1), Number(text.alpha), { space: "srgb" }) : text
  return Math.round(shown.contrast(behind, "WCAG21") * 100) / 100
}

for (const colorScheme of ["light", "dark"] as const)
  test.describe(`in the ${colorScheme} theme`, () => {
    test.use({ colorScheme })

    test(`[A11Y-05] the home's part not in view reads at 3:1 or more, as large text, in the ${colorScheme} theme`, async ({ page, fixture }) => {
      await open(page, fixture.origin, "/map/")
      const parts = sheet(page).panel.getByRole("navigation", { name: "Parts of the page" }).getByRole("link")
      await expect(parts.first()).toBeVisible()
      const notCurrent = parts.and(page.locator(":not([aria-current=true])")).first()
      // What already holds: one part is the current one, and another isn't
      await expect(parts.and(page.locator("[aria-current=true]"))).toHaveCount(1)
      expect(await contrastOf(notCurrent)).toBeGreaterThanOrEqual(3)
    })
  })

const laundry = things.laundry.ordinary
const room = laundry && ROOMS.find(({ name }) => `/laundry/${slug(name)}/` === laundry.path)

test.describe("names too long for a phone", () => {
  test("[A11Y-04] dining, with a dish named by 200 letters and no space, never scrolls sideways", async ({ page, context, fixture }) => {
    test.skip(!menuDay, "the build has no menus")
    await skewClock(context, atClock(menuDay!, "12:00") - Date.now())
    const LONG = "W".repeat(200)
    for (const path of menuDayFiles) {
      const meals = JSON.parse(readFileSync(join(process.env.NOTUNH_DIST!, path), "utf8")) as { stations: { foods: { name: string }[] }[] }[]
      fixture.setJson(path, meals.map(meal => ({ ...meal, stations: meal.stations.map(station => ({ ...station, foods: station.foods.map((food, i) => i === 0 ? { ...food, name: LONG } : food) })) })))
    }
    await open(page, fixture.origin, "/dining/")
    // What already holds: the long name is shown
    await expect(page.getByText(LONG).first()).toBeAttached()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  })

  // A11Y-04's other half, which doesn't happen here: the machine's number wraps
  test("a laundry room, with a machine numbered by 20 digits, never scrolls sideways", async ({ page, fixture }) => {
    test.skip(!room, "the build has no laundry room")
    fixture.setJson(`/api/laundry/rooms/${encodeURIComponent(room!.id)}`, shiftedRoom(Date.now(), room!.id, [{ kind: "washer", status: "free", raw: "AVAILABLE", number: "12345678901234567890" }, { kind: "dryer", status: "free", raw: "AVAILABLE" }]))
    await open(page, fixture.origin, laundry!.path)
    await expect(page.getByText("12345678901234567890").first()).toBeAttached()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  })
})

