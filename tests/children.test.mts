// No derived makes JSX. bruh recomputes a derived shown as a child in its render effect's dirty check, before the
// rendering's scope exists, so what it builds is owned by nothing: its effects stay subscribed and bruh's intl
// elements are kept for good (HOME-01). A function child, `() => <jsx/>`, draws in the scope it's shown in, and
// `keeping` (src/map/ui/common.tsx) keeps a list's rows across its redraws

import { test, expect } from "vitest"
import { globSync, readFileSync } from "node:fs"
import { parseSync } from "vite"

const ROOT = new URL("..", import.meta.url).pathname

type Node = { type?: string, start: number, [key: string]: unknown }

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "start" in value

/** Each node under `node`, itself first */
function* nodesOf(node: unknown): Generator<Node> {
  if (Array.isArray(node))
    for (const each of node)
      yield* nodesOf(each)
  else if (isNode(node)) {
    yield node
    for (const value of Object.values(node))
      if (typeof value === "object")
        yield* nodesOf(value)
  }
}

const isJsx = (node: Node) => node.type === "JSXElement" || node.type === "JSXFragment"

const isFunction = (node: unknown): node is Node =>
  isNode(node) && (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression")

/** Each `r(…)` in a `.tsx` file's text whose function makes JSX, as `file:line` */
const derivedJsx = (file: string, text: string) => {
  const { program, errors } = parseSync(file, text)
  // A file that doesn't parse is read only in part, so a derived past the error would go unseen
  expect(errors, file).toEqual([])
  return [...nodesOf(program)]
    .filter(node => {
      const { type, callee, arguments: [compute] = [] } = node as Node & { callee?: Node, arguments?: unknown[] }
      return type === "CallExpression" && callee?.type === "Identifier" && callee.name === "r"
        && isFunction(compute) && [...nodesOf(compute)].some(isJsx)
    })
    .map(node => `${file}:${text.slice(0, node.start).split("\n").length}`)
}

test("no r(() => …) makes JSX: a function child draws it in its owner's scope", () => {
  const files = globSync("{*.tsx,{src,dining,laundry,map,p}/**/*.tsx}", { cwd: ROOT })
  expect(files.length).toBeGreaterThan(20)
  expect(files.flatMap(file => derivedJsx(file, readFileSync(ROOT + file, "utf8")))).toEqual([])
})

test("the scan finds a derived that makes JSX however it's written", () => {
  const scan = (text: string) => derivedJsx("x.tsx", text).length
  expect(scan("<p>{r(() => <b />)}</p>")).toBe(1)
  expect(scan("const rows = r(() => items.value.map(item => <li>{item}</li>))")).toBe(1)
  expect(scan("<p>{r(function () { if (a.value) return <>x</>; return \"y\" })}</p>")).toBe(1)
  expect(scan("<p class={r(() => a.value ? \"on\" : \"off\")}>{() => <b />}{r(() => a.value && \" · on\")}</p>")).toBe(0)
})
