import { test, expect } from "vitest"
import fc from "fast-check"
import { readFileSync } from "node:fs"
import { guideFor } from "../../src/shell/install.mts"

const SAFARI = (version: number, device = "iPhone; CPU iPhone OS 18_7 like Mac OS X") =>
  `Mozilla/5.0 (${device}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version}.0 Mobile/15E148 Safari/604.1`
const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0"

/** Each browser: its user agent, the fingers its screen takes, and what its steps tap, in order */
const BROWSERS: Record<string, [agent: string, touchPoints: number, icons: string[] | undefined]> = {
  "Safari 18 on an iPhone":     [SAFARI(18), 5, ["share", "expand", "add-box"]],
  "Safari 26 on an iPhone":     [SAFARI(26), 5, ["dots", "share", "expand", "add-box"]],
  "Safari 27 on an iPhone":     [SAFARI(27), 5, ["lines", "share", "expand", "add-box"]],
  "Safari on an iPad":          [SAFARI(27, "Macintosh; Intel Mac OS X 10_15_7"), 5, ["share", "expand", "add-box"]],
  "Chrome on an iPhone":        ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1", 5, ["share", "expand", "add-box"]],
  "Instagram on an iPhone":     ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0.0", 5, ["dots", "browser", "add-box"]],
  "Chrome on Android":          [`Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Mobile Safari/537.36`, 5, ["dots-down", "add-box"]],
  "Samsung Internet":           [`Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 5, ["lines", "add-box"]],
  "Firefox on Android":         ["Mozilla/5.0 (Android 15; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0", 5, ["dots-down", "add-box"]],
  "Chrome on a Windows laptop": [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`, 10, ["install"]],
  "Edge":                       [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36 Edg/143.0.0.0`, 0, ["dots", "install"]],
  "Chrome on a Mac":            [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`, 0, ["install"]],
  "Safari on a Mac":            ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15", 0, ["share", "add-box"]],
  "Firefox on a Mac":           ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0", 0, undefined]
}

test.each(Object.entries(BROWSERS))("%s is shown its own way to add notunh", (_, [agent, touchPoints, icons]) => {
  expect(guideFor(agent, touchPoints)?.steps.map(({ icon }) => icon)).toEqual(icons)
})

test("whatever a browser calls itself, each step it's shown has words and an icon the styles draw", () => {
  const styles = readFileSync(new URL("../../src/shell/base.css", import.meta.url), "utf8")
  const part = fc.constantFrom("iPhone", "iPad", "Macintosh", "Android", "Windows", "Version/17.0", "Version/27.0", "CriOS/1", "FxiOS/1", "EdgiOS/1", "Edg/1", "Chrome/1", "SamsungBrowser/1", "Firefox/1", "Safari/1", "Instagram", "Snapchat")
  fc.assert(fc.property(fc.array(part), fc.nat(10), (parts, touchPoints) => {
    for (const { icon, text } of guideFor(parts.join(" "), touchPoints)?.steps ?? []) {
      expect(text).not.toBe("")
      expect(styles).toContain(`.icon-${icon} {`)
    }
  }))
})
