// Every kind of page, as a screen reader, a keyboard, a finger, and a person with large text meet it: one main landmark
// and the map's panel a complementary one beside it; one level-one heading, and no level skipped under it; every
// control named for what it does, no two alike unless they do the same thing; every target at least 44×44; and at
// 200 % text on a narrow phone, nothing past the screen's right edge.
//
// Rows are the build's own things (`grid`) and the pages that are of nothing in particular. Where a check failed by a
// known bug, the row says which, as the ledger found it on that kind of page

import type { Locator, Page } from "@playwright/test"
import { open } from "../fixture.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { sheetOf } from "../support/camera.mts"
import { grid, lacking } from "../support/data.mts"

test.use({ ...phone, serviceWorkers: "block" })

type Row = {
  name:      string,
  path:      string,
  /** Whether it's a page of the map, shown in its panel, or a document of its own */
  isMap:     boolean,
  /** Whether it's one example of its kind, where another of the kind is checked as closely */
  isSecond?: boolean
}

const MAP_PAGES: Row[] = [
  { name: "the map's home", path: "/map/", isMap: true },
  { name: "You", path: "/map/you", isMap: true },
  { name: "Buses", path: "/map/buses", isMap: true },
  { name: "Phone numbers", path: "/map/phones", isMap: true },
  { name: "the week", path: "/map/week", isMap: true },
  { name: "the new event form", path: "/map/new", isMap: true }
]

const DOCUMENTS: Row[] = [
  { name: "the front door", path: "/", isMap: false },
  { name: "dining", path: "/dining/", isMap: false },
  { name: "the laundry list", path: "/laundry/", isMap: false }
]

const ROWS: Row[] = [
  ...MAP_PAGES,
  ...grid.map(thing => ({ name: `${thing.isOdd ? "an odd" : "an ordinary"} ${thing.kind}`, path: thing.path, isMap: thing.path.startsWith("/map/"), isSecond: thing.isOdd })),
  ...DOCUMENTS
]

/** Where a page's controls are: the map's panel, or a document's body */
const scope = (page: Page, row: Row): Locator =>
  row.isMap ? sheetOf(page) : page.locator("body")

/** Opens a row's page, once what it shows is in */
const visit = async (page: Page, origin: string, row: Row) => {
  await open(page, origin, row.path)
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible()
}

test.describe("every kind the build lacks", () => {
  for (const kind of lacking)
    test(`a page of a ${kind}`, () => {
      test.skip(true, `the build has no ${kind}`)
    })
})

for (const row of ROWS)
  test(`${row.isMap ? "[A11Y-07] " : ""}${row.name} has one main landmark, one level-one heading, and no level skipped under it${row.isMap ? ", beside the panel as a complementary landmark" : ""}`, async ({ page, fixture }) => {
    await visit(page, fixture.origin, row)
    // What already holds: the panel, where it's a map page, is complementary
    if (row.isMap)
      await expect(sheetOf(page)).toBeVisible()
    // Asked until it holds, as a page is headed by what its link says until what it's of has loaded, and a heading
    // read as one is swapped for the other is neither
    await expect(async () => {
      const levels = await page.getByRole("heading").evaluateAll(headings => headings.filter(heading => heading.checkVisibility()).map(heading => Number(heading.getAttribute("aria-level") ?? heading.tagName.slice(1))))
      const skipped = levels.flatMap((level, i) => i > 0 && level > levels[i - 1] + 1 ? [`h${levels[i - 1]} → h${level}`] : [])
      expect(levels.filter(level => level === 1), "level-one headings").toHaveLength(1)
      expect(skipped, "levels skipped").toEqual([])
    }).toPass({ timeout: 5000 })
    await expect(page.getByRole("main"), "the main landmark").toHaveCount(1)
  })

/** Which controls a person can tap: buttons, links, fields, and anything with a button's role, in sight */
const CONTROLS = "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=switch], [role=tab]"

/**
 * The controls under 44×44, by a line naming each and its size: a link inline in a sentence is exempt, as WCAG's
 * target size exempts it. A control's target is all that takes its taps: its own box, grown by a ::after drawn around
 * it for that (base.css), and the label it's within, as a checkbox's
 */
const smallTargets = (within: Locator) =>
  within.evaluate((root, selector) =>
    [...root.querySelectorAll<HTMLElement>(selector)]
      .filter(element => element.checkVisibility() && !element.closest("[inert], [aria-hidden=true]"))
      .filter(element => !(element.matches("a") && getComputedStyle(element).display === "inline" && (element.parentElement?.textContent ?? "").trim().length > (element.textContent ?? "").trim().length))
      .map(element => {
        const own = element.getBoundingClientRect()
        const after = getComputedStyle(element, "::after")
        const isAround = !/^(none|normal)$/.test(after.content) && after.position === "absolute"
        // Only past the control's own edges, where its insets are negative, does it grow the target
        const [top, right, bottom, left] = isAround ? [after.top, after.right, after.bottom, after.left].map(inset => Math.min(0, parseFloat(inset) || 0)) : [0, 0, 0, 0]
        const label = element.closest("label")?.getBoundingClientRect()
        return { element, box: { width: Math.max(own.width - left - right, label?.width ?? 0), height: Math.max(own.height - top - bottom, label?.height ?? 0) } }
      })
      .filter(({ box }) => box.width < 43.5 || box.height < 43.5)
      .map(({ element, box }) => `${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40) || element.tagName} ${Math.round(box.width)}×${Math.round(box.height)}`), CONTROLS)

/** Each control's role and accessible name, and where a link goes, from the accessibility tree */
const controlsOf = async (within: Locator) => {
  const lines = (await within.ariaSnapshot()).split("\n")
  const controls: { role: string, name: string, to?: string }[] = []
  lines.forEach((line, i) => {
    const found = line.match(/^\s*- (button|link|checkbox|switch|combobox|textbox|searchbox|tab|radio|menuitem|slider|spinbutton)(?: "((?:[^"\\]|\\.)*)")?/)
    if (!found)
      return
    const to = lines[i + 1]?.match(/^\s*- \/url: (.*)$/)?.[1]
    controls.push({ role: found[1], name: (found[2] ?? "").replace(/\\(.)/g, "$1"), to })
  })
  return controls
}

/** A name that says nothing of what a control does: none, a symbol alone, or a library's default */
const isMeaningless = (name: string) =>
  !/[\p{L}\p{N}]/u.test(name) || /^Map marker$/i.test(name)

/**
 * Where a check failed by a known bug, by row, whatever the build's data (dining's and the laundry list's at 200 % in
 * WebKit alone, whose text is wider); and the rows whose result is the data's, left out of that check: the week's and
 * the home's names alike depend on which events repeat in them (a week made to repeat one is flows/a11y.browser.mts')
 */
const NAMES_KNOWN = new Set(["an ordinary dining"])
const NAMES_VARY  = new Set(["the week", "the map's home"])
const TEXT_KNOWN  = new Set(["the map's home", "You", "an ordinary dining", "dining", "the laundry list"])

test.describe("every target, and every name", () => {
  for (const row of ROWS.filter(({ isSecond }) => !isSecond)) {
    test(`[A11Y-08] every target on ${row.name} is at least 44×44, a link in a sentence aside @slow`, async ({ page, fixture }) => {
      await visit(page, fixture.origin, row)
      const controls = await scope(page, row).locator(CONTROLS).count()
      // What already holds: the page has controls to measure
      expect(controls).toBeGreaterThan(0)
      expect(await smallTargets(scope(page, row))).toEqual([])
    })

    if (!NAMES_VARY.has(row.name))
      test(`${NAMES_KNOWN.has(row.name) ? "[A11Y-06] " : ""}every control on ${row.name} is named for what it does, and no two alike unless they go to the same place @slow`, async ({ page, fixture }) => {
        await visit(page, fixture.origin, row)
        const controls = await controlsOf(scope(page, row))
        expect(controls.length).toBeGreaterThan(0)
        const meaningless = controls.filter(({ role, name }) => role !== "textbox" && role !== "searchbox" && role !== "combobox" && isMeaningless(name)).map(({ role, name }) => `${role} "${name}"`)
        const byName = Map.groupBy(controls.filter(({ name }) => name), ({ role, name }) => `${role} "${name}"`)
        const alike = [...byName].filter(([, same]) => same.length > 1 && new Set(same.map(({ to }) => to ?? Symbol())).size > 1).map(([name, same]) => `${name} ×${same.length}`)
        expect({ meaningless, alike }).toEqual({ meaningless: [], alike: [] })
      })
  }
})

test.describe("at 200 % text on a narrow phone", () => {
  // An iPhone at its largest text, as wide as 200 % makes a 390 px screen
  test.use({ viewport: { width: 195, height: 422 }, deviceScaleFactor: 6 })

  for (const row of ROWS.filter(({ isSecond }) => !isSecond))
    test(`${TEXT_KNOWN.has(row.name) ? "[A11Y-02] " : ""}${row.name} never scrolls sideways and has no control past the screen's right edge @slow`, async ({ page, fixture }) => {
      await visit(page, fixture.origin, row)
      const over = await page.evaluate(selector => {
        // A row that scrolls sideways on purpose, like a row of chips, holds what's past the edge
        const scrolls = (element: Element) => {
          for (let at = element.parentElement; at; at = at.parentElement)
            if (/auto|scroll/.test(getComputedStyle(at).overflowX) && at !== document.documentElement && at !== document.body)
              return true
          return false
        }
        const past = [...document.querySelectorAll<HTMLElement>(selector)]
          .filter(element => element.checkVisibility() && !scrolls(element) && element.getBoundingClientRect().right > innerWidth + 0.5)
          .map(element => `${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)} to ${Math.round(element.getBoundingClientRect().right)}`)
        return { scrolled: document.documentElement.scrollWidth - innerWidth, past }
      }, CONTROLS)
      expect(over).toEqual({ scrolled: 0, past: [] })
    })
})

// Not checked: an odd example of each kind for targets, names, and text size, whose rules are its kind's, as the
// ordinary one shows them; and `/p/<id>`, which needs an event made on the Worker (A11Y-07's heading there is PIN's)
