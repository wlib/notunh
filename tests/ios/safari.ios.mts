// What only Mobile Safari shows: its storage, which in an automated session isn't kept from one load to the next
// unless a service worker is active, as a Private tab's may not be; the back-forward cache, which Playwright's
// desktop WebKit has none of; and the system's Text Size, which no browser's settings stand in for. The dining page
// is the page here, as it asks only this machine

import { spawnSync } from "node:child_process"
import { type Safari, expect, test } from "./safari.mts"

/** The dining page's filters: how many diet chips are pressed, and what the summary says */
const filtersOf = (safari: Safari) =>
  safari.run<{ chips: number, pressed: number, summary: string }>(`
    for (let tries = 0; tries < 100 && !document.querySelector("details button[aria-pressed]"); tries++)
      await new Promise(resolve => requestAnimationFrame(resolve))
    const chips = [...document.querySelectorAll("details button[aria-pressed]")]
    return { chips: chips.length, pressed: chips.filter(chip => chip.getAttribute("aria-pressed") === "true").length, summary: document.querySelector("details summary")?.textContent ?? "" }
  `)

/** Taps the dining page's nth diet chip, its filters opened, as a finger does but by script */
const tapChip = (safari: Safari, n: number) =>
  safari.run(`
    for (let tries = 0; tries < 100 && !document.querySelector("details button[aria-pressed]"); tries++)
      await new Promise(resolve => requestAnimationFrame(resolve))
    const details = document.querySelector("details")
    details.open = true
    details.querySelectorAll("button[aria-pressed]")[arguments[0]].click()
  `, n)

/** Whether a service worker controls the page */
const isControlled = (safari: Safari) =>
  safari.run<boolean>("return navigator.serviceWorker?.controller != null")

test.describe(() => {
  // Storage that isn't kept between loads keeps nothing to come back to, so what's chosen comes back from the Worker
  test.use({ hasWorker: true })

  test("[BRUH-01] with no service worker, two diets chosen on two loads of the dining page both stay on", async ({ safari, fixture }) => {
    // No worker to keep the page's storage, as on a page whose worker never installed
    await fixture.setStatus("/sw.js", 404)
    await safari.go(`${fixture.origin}/dining/`)
    expect(await isControlled(safari)).toBe(false)
    expect((await filtersOf(safari)).chips).toBeGreaterThanOrEqual(2)
    await tapChip(safari, 0)
    await expect.poll(() => filtersOf(safari)).toMatchObject({ pressed: 1 })
    // Sent, a moment after the tap
    await expect.poll(() => fixture.requests.includes("/api/state"), { timeout: 10_000 }).toBe(true)
    await safari.go(`${fixture.origin}/dining/`)
    await tapChip(safari, 1)
    await expect.poll(() => filtersOf(safari), { timeout: 10_000 }).toMatchObject({ pressed: 2, summary: expect.stringMatching(/· 2 on$/) })
  })
})

test("[G-16] with the service worker active, two diets chosen on two loads of the dining page are both on at the third", async ({ safari, fixture }) => {
  await safari.go(`${fixture.origin}/dining/`)
  await expect.poll(() => isControlled(safari), { timeout: 15_000 }).toBe(true)
  await tapChip(safari, 0)
  await expect.poll(() => filtersOf(safari)).toMatchObject({ pressed: 1 })
  await safari.go(`${fixture.origin}/dining/`)
  await tapChip(safari, 1)
  await expect.poll(() => filtersOf(safari)).toMatchObject({ pressed: 2 })
  await safari.go(`${fixture.origin}/dining/`)
  await expect.poll(() => filtersOf(safari), { timeout: 10_000 }).toMatchObject({ pressed: 2, summary: expect.stringMatching(/· 2 on$/) })
})

test("[G-18] the dining page, left for another and come back to by Back, is restored from the back-forward cache", async ({ safari, fixture }) => {
  await safari.go(`${fixture.origin}/dining/`)
  await safari.run(`
    sessionStorage.setItem("test-restored", "")
    addEventListener("pageshow", event => { if (event.persisted) sessionStorage.setItem("test-restored", "yes") })
  `)
  await safari.go(`${fixture.origin}/dining/?hall=x`)
  await safari.run("history.back()")
  await expect.poll(() => safari.url()).toBe(`${fixture.origin}/dining/`)
  await expect.poll(() => safari.run<string>(`return sessionStorage.getItem("test-restored")`)).toBe("yes")
})

test("[A11Y-01] the system's largest Text Size makes the dining page's text larger", async ({ safari, fixture }) => {
  const textSize = (size?: string) => {
    const set = spawnSync("xcrun", ["simctl", "ui", safari.udid, "content_size", ...size ? [size] : []], { encoding: "utf8" })
    expect(set.status).toBe(0)
    return set.stdout.trim()
  }
  const rootSize = () =>
    safari.run<number>(`return parseFloat(getComputedStyle(document.documentElement).fontSize)`)
  const before = textSize()
  try {
    textSize("large")
    await safari.go(`${fixture.origin}/dining/`)
    const usual = await rootSize()
    textSize("accessibility-extra-extra-extra-large")
    await safari.go(`${fixture.origin}/dining/?larger`)
    await expect.poll(rootSize).toBeGreaterThan(usual)
  }
  finally {
    textSize(before)
  }
})
