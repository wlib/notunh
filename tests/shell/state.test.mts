import { test, expect, vi, afterEach } from "vitest"
import fc from "fast-check"
import { fakePage, leavePage } from "./page.mts"

afterEach(leavePage)

const NOON = Date.UTC(2026, 9, 7, 16)

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  }
  catch {
    return null
  }
}

const readList = (stored: unknown) =>
  Array.isArray(stored) && stored.every(item => typeof item === "string") ? stored : []

test("a remembered value comes back on the next visit as it was left, and anything else stored reads as the default", async () => {
  await fc.assert(fc.asyncProperty(
    fc.oneof(fc.string(), fc.json(), fc.constant("[1, 2")),
    fc.array(fc.array(fc.string(), { maxLength: 4 }), { maxLength: 5 }),
    async (garbage, values) => {
      const first = fakePage({ at: NOON, saved: { list: garbage } })
      const { remembered } = await import("../../src/shell/state.mts")
      const list = remembered("list", readList)
      expect(list.peek()).toEqual(readList(parsed(garbage)))
      for (const value of values)
        list.value = value
      await vi.advanceTimersByTimeAsync(0)

      fakePage({ at: NOON, saved: Object.fromEntries(first.storage) })
      const again = await import("../../src/shell/state.mts")
      expect(again.remembered("list", readList).peek()).toEqual(values.at(-1) ?? list.peek())
    }
  ))
})

test("storage that throws, as in private browsing, reads as nothing stored and writes nowhere", async () => {
  fakePage({ at: NOON })
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("full") } })
  const { remembered, stored, store } = await import("../../src/shell/state.mts")
  expect(stored("list")).toBeNull()
  expect(() => store("list", ["a"])).not.toThrow()
  const list = remembered("list", readList)
  list.value = ["a"]
  await vi.advanceTimersByTimeAsync(0)
  expect(list.peek()).toEqual(["a"])
})

test("a derived list compared by isSameList reaches its dependents only when it changes, however often what it follows does", async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.array(fc.array(fc.integer({ min: 0, max: 2 }), { maxLength: 2 }), { minLength: 1, maxLength: 3 }), { maxLength: 10 }),
    async ticks => {
      fakePage({ at: NOON })
      const { r, watch } = await import("bruh/reactive")
      const { isSameList } = await import("../../src/shell/state.mts")
      const source = r<number[]>([])
      const list = r(() => [...source.value], { isEqual: isSameList })
      const seen: number[][] = []
      watch([list], () => void seen.push(list.value))
      await vi.advanceTimersByTimeAsync(0)
      const expected: number[][] = [[]]
      // Each tick sets the source some times over before effects run
      for (const values of ticks) {
        for (const value of values)
          source.value = value
        await vi.advanceTimersByTimeAsync(0)
        if (!isSameList(values.at(-1)!, expected.at(-1)!))
          expected.push(values.at(-1)!)
      }
      expect(seen).toEqual(expected)
    }
  ))
})

test("toggling adds what's missing and takes out what's there, and twice is the same set again", async () => {
  const { toggled, isSameSet } = await import("../../src/shell/state.mts")
  fc.assert(fc.property(fc.uniqueArray(fc.nat({ max: 9 })), fc.nat({ max: 9 }), (items, item) => {
    const set = new Set(items)
    expect(toggled(set, item).has(item)).toBe(!set.has(item))
    expect(isSameSet(toggled(toggled(set, item), item), set)).toBe(true)
    expect(set).toEqual(new Set(items))
  }))
})

/**
 * Tabs over one localStorage, each the module loaded afresh with a window of its own, which hears of what the other
 * tabs store, as a browser's storage event tells every document but the one that wrote
 */
const openTabs = (count: number, saved: Record<string, string> = {}) => {
  const { storage } = fakePage({ at: NOON, saved })
  const windows: EventTarget[] = []
  let writer = 0
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (storage.get(key) === value)
        return
      storage.set(key, value)
      windows.forEach((window, tab) => {
        if (tab !== writer)
          window.dispatchEvent(Object.assign(new Event("storage"), { key, storageArea: localStorage }))
      })
    }
  }
  vi.stubGlobal("localStorage", localStorage)
  const open = async () => {
    const window = new EventTarget()
    windows.push(window)
    vi.stubGlobal("addEventListener", window.addEventListener.bind(window))
    vi.resetModules()
    return import("../../src/shell/state.mts")
  }
  /** Does something as a tab, and lets its effects run while it's still the one writing */
  const as = async (tab: number, act: () => void) => {
    writer = tab
    act()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { storage, open, as, count }
}

test("tabs editing one remembered value each start from what the others wrote, so no tab's write is lost", async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.record({ tab: fc.nat(2), item: fc.constantFrom("a", "b", "c", "d") }), { maxLength: 12 }),
    async ops => {
      const { storage, open, as } = openTabs(3, { list: JSON.stringify(["a"]) })
      const tabs = []
      for (let tab = 0; tab < 3; tab++) {
        const state = await open()
        let saved!: ReturnType<typeof state.remembered<string[]>>
        await as(tab, () => saved = state.remembered("list", readList))
        tabs.push({ state, saved })
      }
      const model = new Set(["a"])
      for (const { tab, item } of ops) {
        // A tab toggles an item in what it has, as a page saving or unsaving a section does
        const { state, saved } = tabs[tab]
        await as(tab, () => saved.value = [...state.toggled(new Set(saved.peek()), item)])
        if (!model.delete(item))
          model.add(item)
        for (const other of tabs)
          expect(new Set(other.saved.peek())).toEqual(model)
        expect(new Set(JSON.parse(storage.get("list")!) as string[])).toEqual(model)
      }
    }
  ))
})

test("a tab follows another's write even where it reads it as something else, without writing it back", async () => {
  const { storage, open, as } = openTabs(2)
  const old = await open()
  const next = await open()
  let plain!: ReturnType<typeof old.remembered<string[]>>
  let sorted!: ReturnType<typeof next.remembered<string[]>>
  await as(0, () => plain = old.remembered("list", readList))
  // A later version of the app that keeps the list sorted
  await as(1, () => sorted = next.remembered("list", stored => readList(stored).toSorted()))
  await as(0, () => plain.value = ["b", "a"])
  expect(sorted.peek()).toEqual(["a", "b"])
  expect(storage.get("list")).toBe(JSON.stringify(["b", "a"]))
})
