// The expected-fail convention, kept honest. A bug that's known is a test of the right behavior, marked as failing
// and titled with its id from the ledger (tests/known-bugs.json): `test.fails("[CAM-01] …")` here in vitest, and in
// the browser tests `test("[CAM-01] …", async ({ page }) => { test.fail(); … })`, or
// `test.fail(browserName === "webkit", "CAM-01")` where one engine alone has it. So every id a title cites is in the
// ledger, and nothing is marked as failing without one. The ids no test cites yet are said, not failed:
// `npx vitest run tests/known.test.mts` shows them, as `npm test` keeps a passing test's notes to itself.
//
// A bug that's fixed stays in the ledger with the wave that fixed it (`fixed`), so the tests that caught it keep its
// id in their titles as guards, and none of them may be marked failing any more
//
// A grid's rows carry their ids as data, `["parking", "Parking", "SRCH-02"]`, and its title brackets the one of its
// row, `[${known}]`: each such literal is in the ledger, and a mark under a title that brackets an interpolated id
// counts as named. A guard, a behavior that works and is worth keeping (the ledger's `G-nn`), is cited the same way,
// `[G-34] …`, and is never the reason a test is marked failing

import { existsSync, globSync, readFileSync } from "node:fs"
import { test, expect } from "vitest"

const TESTS  = new URL(".", import.meta.url).pathname
const LEDGER = new URL("known-bugs.json", import.meta.url).pathname

/** The ledger: each known bug by its id, like "CAM-01", none while there's no file */
const known: Record<string, { title?: string, severity?: string, group?: string, layer?: string, engines?: "both" | "chromium" | "webkit", fixed?: string }> =
  existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : {}

const ID      = /[A-Z][A-Z0-9]*-\d+/
const CITED   = new RegExp(`\\[(${ID.source})\\]`, "g")
/** A guard's id, which the ledger lists apart from its bugs */
const GUARD   = /^G-\d+$/
/** A title that brackets an id given by a grid's row, as `[${known}]` */
const DYNAMIC = /\[\$\{/
/** Whether a ledger id is a bug that's been fixed, which its tests now guard */
const isFixed = (id: string) =>
  known[id]?.fixed !== undefined

/** The ledger's groups, by which a string in a test that's an id of one is known to be one */
const GROUPS  = new Set(Object.keys(known).map(id => id.split("-")[0]))
/** A test, a group of them, or a step, where it's titled: the call, and the title's opening quote */
const TITLED  = /\b(?:test|it|describe)(?:\.\w+)*\(\s*["'`]/
/** A test marked as one that fails */
const FAILING = /\b(?:test|it)\.fails?\(/

/** Every test file but this one, which says the convention's own words, each as its lines */
const files = globSync("**/*.{mts,tsx}", { cwd: TESTS })
  .filter(path => path !== "known.test.mts" && !path.startsWith("fixtures/data/"))
  .map(path => ({ path, lines: readFileSync(TESTS + path, "utf8").split("\n") }))

const indentOf = (line: string) =>
  line.length - line.trimStart().length

/** The titled lines a line sits in or under: its own, then each line above that's indented less than all between */
const titlesOver = (lines: readonly string[], at: number) => {
  const over = [lines[at]]
  let indent = indentOf(lines[at])
  for (let i = at - 1; i >= 0 && indent > 0; i--)
    if (lines[i].trim() && indentOf(lines[i]) < indent) {
      indent = indentOf(lines[i])
      if (TITLED.test(lines[i]))
        over.push(lines[i])
    }
  return over
}

/** Every id cited, with where: in a title, or as the reason a test is marked failing */
const cited = files.flatMap(({ path, lines }) => lines.flatMap((line, i) =>
  TITLED.test(line) || FAILING.test(line)
    ? [...line.matchAll(CITED), ...FAILING.test(line) ? line.matchAll(new RegExp(`["'\`](${ID.source})["'\`]`, "g")) : []].map(([, id]) => ({ id, at: `tests/${path}:${i + 1}` }))
    : []
))

/** Every string in a test that's an id of one of the ledger's groups, as a grid's rows give them */
const literals = files.flatMap(({ path, lines }) => lines.flatMap((line, i) =>
  [...line.matchAll(new RegExp(`["'\`](${ID.source})["'\`]`, "g"))].filter(([, id]) => GROUPS.has(id.split("-")[0])).map(([, id]) => ({ id, at: `tests/${path}:${i + 1}` }))
))

/** Whether a line of a title names a known bug: by its id, or by a row's, bracketed */
const isNaming = (title: string) =>
  [...title.matchAll(CITED)].some(([, id]) => !GUARD.test(id)) || DYNAMIC.test(title)

test("every id a test's title cites, or a grid's row gives, is in the ledger, or is a guard's", () => {
  expect([...cited, ...literals].filter(({ id }) => !Object.hasOwn(known, id) && !GUARD.test(id)).map(({ id, at }) => `${id} at ${at}`)).toEqual([])
})

test("every test marked as failing sits in or under a title that cites a known bug's id, or gives one as the reason", () => {
  const isGivingId = (line: string) =>
    [...line.matchAll(new RegExp(`["'\`](${ID.source})["'\`]`, "g"))].some(([, id]) => !GUARD.test(id))
  const unnamed = files.flatMap(({ path, lines }) => lines.flatMap((line, i) =>
    FAILING.test(line) && !isGivingId(line) && !titlesOver(lines, i).some(isNaming) ? [`tests/${path}:${i + 1}`] : []
  ))
  expect(unnamed).toEqual([])
})

/**
 * The known bugs a test cites without marking it failing, by design, each with why: the rest are each marked failing
 * somewhere, so taking a mark off while the bug's still in the ledger is caught
 */
const PASSING = {
  "CAM-11": "seen in production alone: the tests that cite it guard what was tried, and pass"
} satisfies Record<string, string>

test("every known bug a test cites is marked failing somewhere, but those that pass by design", () => {
  const isMarkedOver = (lines: readonly string[], at: number, id: string) =>
    titlesOver(lines, at).some(title => title.includes(`[${id}]`))
  const marked = new Set([
    ...literals.map(({ id }) => id),
    ...files.flatMap(({ lines }) => lines.flatMap((line, i) => FAILING.test(line)
      ? [...new Set([...line.matchAll(new RegExp(`["'\`](${ID.source})["'\`]`, "g")), ...titlesOver(lines, i).flatMap(title => [...title.matchAll(CITED)])].map(([, id]) => id))].filter(id => isMarkedOver(lines, i, id) || line.includes(`"${id}"`))
      : []
    )),
    // A property marked by `(known ? test.fails : test)`, whose ids are its rows'
    ...files.flatMap(({ lines }) => lines.flatMap(line => /test\.fails\s*:/.test(line) ? [...line.matchAll(CITED)].map(([, id]) => id) : []))
  ])
  const unmarked = [...new Set(cited.map(({ id }) => id))].filter(id => Object.hasOwn(known, id) && !isFixed(id) && !marked.has(id) && !Object.hasOwn(PASSING, id))
  expect(unmarked).toEqual([])
  expect([...marked].filter(id => isFixed(id) && !literals.some(found => found.id === id))).toEqual([])
})

test("the ledger's ids are ids, each with a title, and those no test cites yet are said", () => {
  expect(Object.keys(known).filter(id => !new RegExp(`^${ID.source}$`).test(id))).toEqual([])
  expect(Object.entries(known).filter(([, bug]) => typeof bug?.title !== "string").map(([id]) => id)).toEqual([])
  const uncited = Object.keys(known).filter(id => !isFixed(id) && ![...cited, ...literals].some(found => found.id === id))
  if (uncited.length)
    console.info(`Known bugs no test cites yet (${uncited.length} of ${Object.keys(known).length}): ${uncited.join(", ")}`)
})

test("the scan reads the convention as written", () => {
  const lines = [
    `test("[CAM-01] a place opened at half is framed", async ({ page, browserName }) => {`,
    `  test.fail()`,
    `})`,
    `test("a trip is framed", async ({ page, browserName }) => {`,
    `  test.fail(browserName === "webkit", "CAM-02")`,
    `  if (true)`,
    `    test.fail()`,
    `})`,
    `test.fails("[TIME-3] the week turns over at midnight", () => {})`,
    `it.fails("turns over", () => {})`,
    `test("[G-05] a holiday is free", () => {`,
    `  test.fail()`,
    `})`,
    `for (const [typed, known] of ROWS)`,
    `  test(\`\${known ? \`[\${known}] \` : ""}"\${typed}" leads\`, () => {`,
    `    test.fail(known !== undefined, known)`,
    `  })`
  ]
  const isNamed = (at: number) => titlesOver(lines, at).some(isNaming) || /["'`]CAM-\d+["'`]/.test(lines[at])
  expect(lines.map((line, i) => FAILING.test(line) ? isNamed(i) : undefined)).toEqual([undefined, true, undefined, undefined, true, undefined, false, undefined, true, false, undefined, false, undefined, undefined, undefined, true, undefined])
})
