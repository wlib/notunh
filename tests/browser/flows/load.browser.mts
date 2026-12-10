// What the map does while nobody's doing anything with it: in view and still, it draws only when something changes,
// the location dot's included; out of view, it asks nothing of anyone, and back in view it catches up at once

import { open } from "../fixture.mts"
import { expect, hide, phone, show, test } from "../support/contexts.mts"
import { search } from "../support/app.mts"
import { mapReady } from "../support/camera.mts"
import { hasTiles } from "../support/data.mts"

test.use({ ...phone, serviceWorkers: "block" })

test("[LOAD-09] a still map, with the location dot shown and not followed, draws at most 5 times in 5 s", async ({ page, fixture }) => {
  test.skip(!hasTiles, "the build has no map tiles")
  await open(page, fixture.origin, "/map/")
  await mapReady(page)
  // What already holds: the dot is on the map, where the phone is
  await expect.poll(() => page.evaluate(() => globalThis.__map!.getSource("you") !== undefined)).toBe(true)
  // The frames drawn over five seconds of the page's own time, from once it's still
  const drawn = await page.evaluate(() => new Promise<number>(resolve => {
    const map = globalThis.__map!
    let frames = 0
    const counted = () => frames++
    map.once("idle", () => {
      map.on("render", counted)
      setTimeout(() => {
        map.off("render", counted)
        resolve(frames)
      }, 5000)
    })
    map.triggerRepaint()
  }))
  expect(drawn).toBeLessThanOrEqual(5)
})

test.describe("out of view", () => {
  // The Worker answers, as the site always has one, so nothing failed is being tried again
  test.use({ hasWorker: true })

  test("[G-46] the map out of view for two minutes asks nothing of any host, and asks again within a second of coming back", async ({ page, fixture }) => {
    await page.clock.install()
    const asked: string[] = []
    page.on("request", request => asked.push(request.url()))
    await open(page, fixture.origin, "/map/")
    await expect(search(page).field).toBeVisible()
    await page.waitForLoadState("networkidle")
    // What already holds: in view, the map polls what's live
    const loaded = asked.length
    await expect.poll(async () => {
      await page.clock.fastForward(15_000)
      return asked.length
    }, "polled in view").toBeGreaterThan(loaded)
    await hide(page)
    const before = asked.length
    for (let elapsed = 0; elapsed < 120_000; elapsed += 15_000)
      await page.clock.fastForward(15_000)
    expect(asked.slice(before), "what was asked while out of view").toEqual([])
    await show(page)
    await page.clock.fastForward(1000)
    await expect.poll(() => asked.length, "asked again on coming back").toBeGreaterThan(before)
  })
})
