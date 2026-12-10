// The map's flows as a person finds them, each a page object made of roles and labels, so a redesign that keeps the
// words changes nothing here and one that changes them changes one place: the sheet, search, a thing's page,
// Directions, and You. A spec asks these for locators and does its own expecting:
//
//   const { field, option } = search(page)
//   await field.fill("Kingsbury")
//   await expect(option("Kingsbury Hall")).toBeVisible()
//
// The panel itself is found by `sheetOf` (support/camera.mts), the one place that knows how

import { expect, type Page } from "@playwright/test"
import type { Detent } from "../../../src/map/detents.mts"
import { settled, sheetOf } from "./camera.mts"

/**
 * The sheet: the panel, its grabber, the heading of what it shows, and Back; the detent it rests at, as a person
 * sees it, and a way to take it to another as a person would
 */
export const sheet = (page: Page) => {
  const panel   = sheetOf(page)
  const grabber = panel.getByRole("button", { name: /^(Lower|Raise) the panel$/ })

  /** How many px of the screen the sheet covers, once it's still */
  const height = async () => {
    await settled(page)
    return panel.evaluate(element => Math.round(innerHeight - element.getBoundingClientRect().top))
  }

  /** Where the sheet rests, once it's still, or none where the panel is no sheet, as on a desktop */
  const detent = async (): Promise<Detent | undefined> => {
    // The app names its grabber as it starts, sheet or not, so until then there's nothing to tell by
    await panel.getByRole("button", { name: /^(Lower|Raise) the panel$/, includeHidden: true }).waitFor({ state: "attached" })
    if (!await grabber.isVisible())
      return undefined
    if (await grabber.getAttribute("aria-label") === "Raise the panel")
      return "lowered"
    // Half is never over 45% of the screen (src/map/ui/sheet.mts), and tall is all but the map left above it
    return await height() > (page.viewportSize()!.height) * 0.5 ? "tall" : "half"
  }

  /** A drag of the grabber a third of the screen up or down, let go while moving, which lands on the next detent that way */
  const flick = async (isUp: boolean) => {
    await settled(page)
    const box = (await grabber.boundingBox())!
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + page.viewportSize()!.height * (isUp ? -0.3 : 0.3), { steps: 6 })
    await page.mouse.up()
  }

  /**
   * Takes the sheet to a detent: dragged by its grabber, a detent at a time; or by a tap of the grabber or Enter on
   * it, which lower it or bring it back to half, and never reach tall
   */
  const setDetent = async (to: Detent, by: "drag" | "tap" | "key" = "drag") => {
    const ORDER: Detent[] = ["lowered", "half", "tall"]
    if (by !== "drag" && to === "tall")
      throw new Error("Only a drag takes the sheet to tall: the grabber's tap and its key lower it or bring it back to half")
    for (let moves = 0; moves < 3; moves++) {
      const from = await detent()
      if (from === undefined)
        throw new Error("The panel is no sheet here, so it has no detents")
      if (from === to)
        return
      if (by === "drag")
        await flick(ORDER.indexOf(to) > ORDER.indexOf(from))
      else if (by === "tap")
        await grabber.click()
      else
        await grabber.press("Enter")
    }
    await expect.poll(detent, `the sheet taken to ${to} by ${by}`).toBe(to)
  }

  return {
    panel,
    grabber,
    /** The heading of what the sheet shows: a page's title, or the map's own on the home */
    heading: panel.getByRole("heading", { level: 1 }),
    /** Back, which says where to: "Back to Map" */
    back:    panel.getByRole("button", { name: /^Back to / }),
    height,
    detent,
    setDetent
  }
}

/** The home's search: its field, the places it suggests, the groups of what else it finds, and choosing one */
export const search = (page: Page) => {
  const field  = page.getByPlaceholder("Search campus")
  const option = (name: string | RegExp) => page.getByRole("option", { name, exact: true })
  return {
    field,
    /** Clears what's typed, by the field's own button */
    clear:   page.getByRole("button", { name: "Clear search" }),
    /** Every place suggested, those further off included */
    options: page.getByRole("option"),
    /** A place suggested, by its name */
    option,
    /** A group of what else was found, by its label: "Courses", "Dining", "Parking", "Fraternities and sororities" */
    group:   (label: string | RegExp) => page.getByRole("region", { name: label }),
    /** Types, replacing what was typed */
    type:    (query: string) => field.fill(query),
    /** Chooses a place suggested, as a tap does */
    pick:    (name: string | RegExp) => option(name).click(),
    /** Enter, which takes the suggestion the arrow keys are on, the first unless they've moved */
    enter:   () => field.press("Enter")
  }
}

/** A thing's page in the sheet: its heading, and what it offers. A kind without one of these has none to find */
export const thing = (page: Page) => {
  const panel = sheetOf(page)
  return {
    heading:    panel.getByRole("heading", { level: 1 }),
    directions: panel.getByRole("button", { name: "Directions", exact: true }),
    /** Save, pressed once saved, when it reads "Saved" */
    save:       panel.getByRole("button", { name: /^Saved?$/ }),
    share:      panel.getByRole("button", { name: "Share", exact: true }),
    remind:     panel.getByRole("button", { name: "Remind me", exact: true }),
    back:       panel.getByRole("button", { name: /^Back to / })
  }
}

/** Directions: its ends, when, the ways there, and the steps of the one chosen */
export const directions = (page: Page) => {
  const panel = sheetOf(page)
  // A way there is a button that opens its steps, shut or open
  const itineraries = panel.getByRole("button", { expanded: false }).or(panel.getByRole("button", { expanded: true }))
  const chosen = panel.getByRole("listitem").filter({ has: page.getByRole("button", { expanded: true }) })
  return {
    /** From the home, the round button beside the search */
    open:      page.getByRole("button", { name: "Directions", exact: true }),
    from:      panel.getByRole("combobox", { name: "From" }),
    to:        panel.getByRole("combobox", { name: "To" }),
    swap:      panel.getByRole("button", { name: "Swap start and destination" }),
    /** A place suggested for whichever end is being typed */
    option:    (name: string | RegExp) => page.getByRole("option", { name, exact: true }),
    leaveNow:  panel.getByRole("button", { name: "Leave now" }),
    /** Arrive by, the button that asks for a time, and the time's field */
    arriveBy:  panel.getByRole("button", { name: "Arrive by" }),
    arriveAt:  panel.getByLabel("Arrive by"),
    saveTrip:  panel.getByRole("button", { name: "Save trip", exact: true }),
    /** The ways there by bus, the best first */
    itineraries,
    /** Walking the whole way */
    walk:      panel.getByRole("button", { name: /^(Or walk|Walk) / }),
    /** Opens a way there, by its place in the list */
    choose:    (n: number) => itineraries.nth(n).click(),
    /** The steps of the way chosen, in order */
    steps:     chosen.getByRole("list").getByRole("listitem"),
    /** The other times the way chosen leaves */
    others:    chosen.getByRole("group", { name: "Other departures" }).getByRole("button")
  }
}

/** You: who this device is, and what's kept for them */
export const you = (page: Page) => {
  const panel = sheetOf(page)
  return {
    /** From the home, the round button beside the search */
    open:     page.getByRole("button", { name: "You", exact: true }),
    heading:  panel.getByRole("heading", { level: 1 }),
    email:    panel.getByLabel("UNH email"),
    sendCode: panel.getByRole("button", { name: "Send code" }),
    code:     panel.getByLabel("Code from the email"),
    verified: panel.getByText("Verified as"),
    /** Linking another device: the code this one shows, and the field for the other's */
    link:     panel.getByRole("region", { name: "Link a device" }),
    showCode: panel.getByRole("button", { name: "Show a code on this device" }),
    /** A list of what's kept, by its name: "Reminders", "Saved sections" */
    list:     (name: string | RegExp) => panel.getByRole("list", { name }),
    /** What the page last said of itself */
    status:   panel.getByRole("status")
  }
}
