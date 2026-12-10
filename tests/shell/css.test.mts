// The shared stylesheet as written (src/shell/base.css), for what holds of it whatever page draws it: that text
// follows the size a person set for it

import { test, expect } from "vitest"
import { readFileSync } from "node:fs"

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8")

const base = read("shell/base.css")

/** The declarations of a sheet's first rule for a selector, by property, its comments aside */
const ruleOf = (css: string, selector: string) => {
  const [, body] = css.match(new RegExp(`(?:^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{([^}]*)}`, "m")) ?? []
  return Object.fromEntries((body ?? "").replace(/\/\*[\s\S]*?\*\//g, "").split(";").map(declaration => declaration.split(":").map(part => part.trim())).filter(([property, value]) => property && value).map(([property, ...value]) => [property, value.join(":")]))
}

test("the root rule is read: its font, its line height, and that it follows both color schemes", () => {
  const root = ruleOf(base, ":root")
  expect(root["color-scheme"]).toBe("light dark")
  expect(root["font-family"]).toContain("system-ui")
  expect(+root["line-height"]).toBeGreaterThan(1)
  expect(root["font-size"]).toBeDefined()
})

test("[A11Y-01] the root's text size is relative to the size a person set, never a number of px, and iOS may adjust it", () => {
  const root = ruleOf(base, ":root")
  // A size in px pins every rem, whatever Text Size or a browser's default font size says
  expect(root["font-size"]).not.toMatch(/^\d+(\.\d+)?px$/)
  expect(root["font-size"]).toMatch(/%|rem|em\b|-apple-system|clamp|max|min|calc/)
  expect(root["text-size-adjust"]).not.toBe("none")
})
