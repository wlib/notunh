// Time passing over an open page: put away for under an hour, it's as it was; for over an hour, it starts afresh on
// the map with no trip chosen; and in view at midnight, it turns to the new day where it is, with no reload

import { open } from "../fixture.mts"
import { expect, hide, moveClock, phone, show, skewClock, test } from "../support/contexts.mts"
import { directions, search, thing } from "../support/app.mts"
import { build, shiftedMenus, things } from "../support/data.mts"
import { mark, isMarked } from "./sw.support.mts"
import { HOUR, atClock, localDay } from "../../../src/shared/time.mts"

const MINUTE = HOUR / 60

test.use({ ...phone, serviceWorkers: "block" })

const place = things.place.ordinary

/** The trip kept for the visit, as the map keeps it */
const kept = (page: import("@playwright/test").Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("map-trip") ?? sessionStorage.getItem("map-trip") ?? "null") as { to?: unknown } | null)

test("[G-01] Directions put away for 59 minutes is as it was, and for 61 starts afresh on the map with no trip chosen", async ({ persistentContext, fixture }) => {
  test.skip(!place, "the build has no building")
  // The fresh start reloads, which a throwaway WebKit context survives only with its storage on disk
  await skewClock(persistentContext, 0)
  const page = persistentContext.pages()[0]
  await open(page, fixture.origin, place!.path)
  await expect(thing(page).heading).toHaveText(place!.name)
  await thing(page).directions.click()
  await expect(directions(page).to).toHaveValue(place!.name)
  const address = page.url()
  await expect.poll(async () => (await kept(page))?.to, "the trip kept").toBeTruthy()
  await mark(page)

  await hide(page)
  await moveClock(page, 59 * MINUTE)
  await show(page)
  await expect(directions(page).to).toHaveValue(place!.name)
  expect([page.url(), await isMarked(page)]).toEqual([address, true])

  await hide(page)
  await moveClock(page, (59 + 61) * MINUTE)
  await show(page)
  await expect.poll(() => isMarked(page), "reloaded").not.toBe(true)
  await page.waitForLoadState("load")
  await expect(search(page).field).toBeVisible()
  expect(new URL(page.url()).pathname).toBe("/map/")
  expect((await kept(page))?.to).toBeUndefined()
})

test("[G-02] dining in view at midnight turns Today to the new day, with no reload", async ({ page, fixture }) => {
  const start = atClock(localDay(Date.now()), "23:59")
  const menus = shiftedMenus(start)
  test.skip(!menus || Object.values(menus.days).every(days => Object.keys(days).length < 2), "the build has no menus of two days")
  fixture.setJson(build.data.menus, menus)
  await page.clock.install({ time: start })
  await open(page, fixture.origin, "/dining/")
  const today = page.getByRole("group", { name: "Day" }).getByRole("button", { name: /^Today/ })
  await expect(today).toBeVisible()
  const before = await today.textContent()
  await mark(page)
  for (let elapsed = 0; elapsed <= 75_000; elapsed += 15_000)
    await page.clock.fastForward(15_000)
  await expect(today).not.toHaveText(before!)
  await expect(today).toBeVisible()
  expect(await isMarked(page)).toBe(true)
})
