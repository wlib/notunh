// People's own events, with a host and guests, against the Worker's app: the last spot goes to exactly one of two
// taps made at once; reports from two people hide an event; a link-only event stays its host's and its guests' by its
// link; only its host edits it, and never to fewer spots than are going; what someone typed stays text, wherever it's
// shown and served; and the known bugs of the event's pages, each the right behavior, marked as failing by its id.
// People are devices asking the Worker's procedures (pin.support.mts), and a browser is one of them by its cookie, so
// nothing here fills the form, which pin-form.browser.mts and ../social.browser.mts do

import type { BrowserContext, BrowserContextOptions, Page } from "@playwright/test"
import { type Fixture, open } from "../fixture.mts"
import type { Pin } from "../../../src/social/event.mts"
import { pinPath } from "../../../src/social/event.mts"
import { urlOf } from "../../../src/map/link.mts"
import { expect, hide, phone, routed, show, test } from "../support/contexts.mts"
import { sheet } from "../support/app.mts"
import { measure } from "../support/camera.mts"
import { hasTiles } from "../support/data.mts"
import { type Someone, deviceOf, eventForm, newPin, pinPage, someone, timesFrom, workerNow } from "./pin.support.mts"
import { HOUR } from "../../../src/shared/time.mts"

test.use({ ...phone, hasWorker: true })

const eventPath = (id: string) =>
  urlOf({ kind: "event", id })

type Another = (options?: BrowserContextOptions) => Promise<BrowserContext>

/** An event made by a host of its own, an hour from now by the Worker's clock unless told */
const hosted = async (fixture: Fixture, overrides: Parameters<typeof newPin>[1] = {}) => {
  const host = someone(fixture.origin)
  const now = await workerNow(fixture.origin)
  const pin = await host.call("makePin", newPin(now, overrides))
  return { host, pin, now }
}

/** An event with times to pick, the first set by its host once `markers` have marked it */
const setAfterMarks = async (fixture: Fixture, markers: readonly Someone[], overrides: Parameters<typeof newPin>[1] = {}) => {
  const now = await workerNow(fixture.origin)
  const { host, pin } = await hosted(fixture, { times: timesFrom(now + HOUR, 2), ...overrides })
  for (const marker of markers)
    await marker.call("mark", pin.id, 0, true)
  return { host, pin: await host.call("setTime", pin.id, 0) }
}

/** Two guests, each on the event's page with Going to tap, tap it at once: who got the spot, and who didn't */
const raceForLast = async (fixture: Fixture, anotherContext: Another, pin: Pin, guests: readonly [Someone, Someone]) => {
  const pages: Page[] = []
  for (const guest of guests) {
    const { page } = await deviceOf(fixture, anotherContext(), guest)
    await open(page, fixture.origin, pinPath(pin.id))
    await expect(pinPage(page).going).toHaveText(`Going · ${pin.spots! - 1} of ${pin.spots}`)
    pages.push(page)
  }
  await Promise.all(pages.map(page => pinPage(page).going.click()))
  // Each has its answer, as Going is pressed as it's tapped and busy until then: Going pressed, or told it's full
  await expect.poll(async () => (await Promise.all(pages.map(async page => await pinPage(page).going.getAttribute("aria-busy") !== "true" && (await pinPage(page).going.getAttribute("aria-pressed") === "true" || await page.getByRole("status").filter({ hasText: /^Full$/ }).count() > 0)))).every(Boolean)).toBe(true)
  const pressed = await Promise.all(pages.map(page => pinPage(page).going.getAttribute("aria-pressed")))
  return { pressed, winner: pages[pressed.indexOf("true")], loser: pages[pressed.indexOf("false")] }
}

test("[G-52] of two guests who tap Going at once for the last spot, exactly one is going, and the other is told it's full", async ({ fixture, anotherContext }) => {
  const { pin } = await hosted(fixture, { spots: 2 })
  await someone(fixture.origin).call("setGoing", pin.id, true)
  const guests = [someone(fixture.origin), someone(fixture.origin)] as const
  const { pressed, winner, loser } = await raceForLast(fixture, anotherContext, { ...pin, spots: 2 }, guests)
  expect(pressed.toSorted()).toEqual(["false", "true"])
  await expect(pinPage(winner).going).toHaveText("Going · 2 of 2")
  await expect(loser.getByRole("status")).toHaveText("Full")
  // The Worker has two going, of whom the loser isn't one, which its page says once it's opened again
  const read = await Promise.all(guests.map(guest => guest.call("pin", pin.id)))
  expect(read.map(({ going }) => going)).toEqual([2, 2])
  expect(read.filter(({ isGoing }) => isGoing)).toHaveLength(1)
  await loser.reload()
  await expect(pinPage(loser).going).toHaveText("Full")
  await expect(pinPage(loser).going).toBeDisabled()
})

test("[PIN-23] a guest who marked the time set and lost the last spot isn't asked Going? over a Full they can't tap", async ({ fixture, anotherContext }) => {
  const guests = [someone(fixture.origin), someone(fixture.origin)] as const
  const { pin } = await setAfterMarks(fixture, guests, { spots: 2 })
  await someone(fixture.origin).call("setGoing", pin.id, true)
  const { loser } = await raceForLast(fixture, anotherContext, pin, guests)
  await loser.reload()
  await expect(pinPage(loser).going).toHaveText("Full")
  await expect(pinPage(loser).going).toBeDisabled()
  await expect(pinPage(loser).asked).toHaveCount(0)
})

test("a guest who marked the time the host set is asked Going?, until they answer", async ({ fixture, context }) => {
  const guest = someone(fixture.origin)
  const { pin } = await setAfterMarks(fixture, [guest])
  const { page } = await deviceOf(fixture, context, guest)
  await open(page, fixture.origin, pinPath(pin.id))
  await expect(pinPage(page).asked).toBeVisible()
  await pinPage(page).going.click()
  await expect(pinPage(page).going).toHaveAttribute("aria-pressed", "true")
  await expect(pinPage(page).asked).toHaveCount(0)
})

test("reports from two people hide an event from everyone, the second told so, and one person's twice don't", async ({ fixture, context, anotherContext }) => {
  const { pin } = await hosted(fixture)
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, pinPath(pin.id))
  await pinPage(page).report.click()
  await expect(page.getByRole("status")).toHaveText("Reported.")
  await pinPage(page).report.click()
  await expect(page.getByRole("status")).toHaveText("Reported.")
  expect((await someone(fixture.origin).ask("pin", pin.id)).status).toBe(200)
  const { page: second } = await deviceOf(fixture, anotherContext())
  await open(second, fixture.origin, pinPath(pin.id))
  await pinPage(second).report.click()
  await expect(second.getByRole("status")).toHaveText("Reported, and hidden.")
  // To anyone who opens it now, its host too, there's no such event
  expect((await someone(fixture.origin).ask("pin", pin.id)).status).toBe(204)
  await page.reload()
  await expect(page.getByText("No such event, or it's gone.")).toBeVisible()
})

for (const where of ["at its link", "on the map"] as const)
  test(`[PIN-25] reporting an event ${where} says Reported. and throws nothing`, async ({ fixture, context }) => {
    const { pin } = await hosted(fixture)
    const { page } = await deviceOf(fixture, context)
    const errors: string[] = []
    page.on("pageerror", error => void errors.push(error.message))
    await open(page, fixture.origin, where === "on the map" ? eventPath(pin.id) : pinPath(pin.id))
    await pinPage(page).report.click()
    await expect(page.getByRole("status")).toHaveText("Reported.")
    // The Worker has it, and the page is as it was
    await expect(pinPage(page).heading(pin.title)).toBeVisible()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))))
    expect(errors).toEqual([])
  })

test("a link-only event stays its host's to edit and delete, and its guest's to go to, by its link, and no stranger's home lists it", async ({ fixture, context, anotherContext }) => {
  const { host, pin } = await hosted(fixture)
  const guest = someone(fixture.origin)
  await guest.call("setGoing", pin.id, true)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, pinPath(pin.id))
  await expect(pinPage(page).going).toHaveText("Going · 1")
  await expect(pinPage(page).edit).toBeVisible()
  await expect(pinPage(page).delete).toBeVisible()
  await expect(pinPage(page).report).toHaveCount(0)
  const { page: theirs } = await deviceOf(fixture, anotherContext(), guest)
  await open(theirs, fixture.origin, pinPath(pin.id))
  await expect(pinPage(theirs).going).toHaveAttribute("aria-pressed", "true")
  await expect(pinPage(theirs).edit).toHaveCount(0)
  await expect(pinPage(theirs).report).toBeVisible()
  // Nobody's list of public events has it
  const day = new Date(pin.start).toLocaleDateString("en-CA", { timeZone: "America/New_York" })
  expect((await someone(fixture.origin).call<Pin[]>("pinsFrom", day, 2)).map(({ id }) => id)).not.toContain(pin.id)
})

for (const who of ["its host", "a guest who's going"] as const)
  test(`[PIN-01] a link-only event is on the home of ${who}`, async ({ fixture, context }) => {
    const { host, pin } = await hosted(fixture)
    const guest = someone(fixture.origin)
    await guest.call("setGoing", pin.id, true)
    const { page } = await deviceOf(fixture, context, who === "its host" ? host : guest)
    // Its page on the map knows whose it is
    await open(page, fixture.origin, eventPath(pin.id))
    await expect(sheet(page).heading).toHaveText(pin.title)
    await expect(who === "its host" ? pinPage(page).edit : pinPage(page).going.and(page.locator("[aria-pressed=true]"))).toBeVisible()
    await sheet(page).back.click()
    await expect(page.getByRole("button", { name: "New event" })).toBeAttached()
    // Its row, and the card leading the home where it's next
    await expect(sheet(page).panel.getByText(pin.title).first()).toBeVisible()
  })

test("[G-56] only its host opens an event's form, which refuses fewer spots than are going in the Worker's words and changes nothing", async ({ fixture, context, anotherContext }) => {
  const { host, pin } = await hosted(fixture, { spots: 3 })
  for (const guest of [someone(fixture.origin), someone(fixture.origin)])
    await guest.call("setGoing", pin.id, true)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, urlOf({ kind: "edit", id: pin.id }))
  const form = eventForm(page)
  await expect(form.heading).toHaveText("Edit event")
  await expect(form.what).toHaveValue(pin.title)
  await expect(form.spots).toHaveValue("3")
  await form.spots.fill("1")
  await form.save.click()
  await expect(form.problem).toContainText("2 are going; spots can't be fewer")
  await expect(form.heading).toHaveText("Edit event")
  expect(await host.call("pin", pin.id)).toMatchObject({ spots: 3, going: 2 })
  // As many as are going is fine
  await form.spots.fill("2")
  await form.save.click()
  await expect(sheet(page).heading).toHaveText(pin.title)
  // Its host, who isn't going, is told it's full
  await expect(pinPage(page).going).toHaveText("Full")
  expect(await host.call("pin", pin.id)).toMatchObject({ spots: 2, going: 2 })

  const { page: theirs } = await deviceOf(fixture, anotherContext())
  await open(theirs, fixture.origin, urlOf({ kind: "edit", id: pin.id }))
  await expect(sheet(theirs).heading).toHaveText("Not your event.")
  await expect(eventForm(theirs).save).toHaveCount(0)
})

test("[G-28] what someone typed as an event's title, place, and details stays text, on the map, at its link, and in the pages served for both", async ({ fixture, context, anotherContext }) => {
  const hostile = {
    title:       `<img src=x onerror="window.__ran=1">Tea & <b>cake</b>`,
    where:       `<script>window.__ran=1</script>"'>`,
    description: `</p><iframe srcdoc="<script>parent.__ran=1</script>"></iframe> javascript:alert(1)`
  }
  const { pin } = await hosted(fixture, hostile)
  const { page } = await deviceOf(fixture, context)
  const dialogs: string[] = []
  page.on("dialog", dialog => void dialogs.push(dialog.message()))
  // As served, read by a browser that runs no script: nothing of it is an element, and the title and the cards' say it as typed
  const unscripted = await (await anotherContext({ javaScriptEnabled: false })).newPage()
  for (const path of [pinPath(pin.id), eventPath(pin.id)]) {
    await unscripted.goto(fixture.origin + path)
    expect(await unscripted.locator("img[src=x], iframe[srcdoc]").count(), path).toBe(0)
    expect(await unscripted.locator("script").evaluateAll(scripts => scripts.filter(script => (!script.getAttribute("type") || /module|javascript/.test(script.getAttribute("type")!)) && script.textContent!.includes("__ran")).length), path).toBe(0)
    expect(await unscripted.title(), path).toContain(hostile.title)
    for (const name of ["og:title", "twitter:title"])
      expect(await unscripted.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute("content"), `${path} ${name}`).toContain(hostile.title)
    expect(await unscripted.locator(`meta[property="og:description"]`).getAttribute("content"), path).toContain(hostile.where)
    await open(page, fixture.origin, path)
    await expect(pinPage(page).heading(hostile.title), path).toBeVisible()
    await expect(page.getByText(hostile.where).first(), path).toBeVisible()
    await expect(page.getByText(hostile.description), path).toBeVisible()
    expect(await page.evaluate(() => [(globalThis as { __ran?: number }).__ran, document.querySelectorAll("iframe, img[src=x]").length]), path).toEqual([undefined, 0])
  }
  expect(dialogs).toEqual([])
})

for (const [id, what] of [["rec:gone-0000", "a Campus Rec program's"], ["25live:999", "a UNH calendar event's"], ["presence:some-club/meeting/2026-01-01", "a club meeting's"]] as const)
  test(`[PIN-07] a link to an event no longer listed, by ${what} id, has a heading saying so, and none of the Worker's own words`, async ({ fixture, page }) => {
    await open(page, fixture.origin, eventPath(id))
    await expect(sheet(page).panel).toBeVisible()
    await expect(sheet(page).heading).toBeVisible()
    await expect(sheet(page).panel).not.toContainText("Invalid")
    await expect(sheet(page).panel).not.toContainText("answered")
  })

for (const where of ["on the map", "at its link"] as const)
  test(`[PIN-08] an event's page ${where} whose read failed asks again, and shows the event within half a minute of the Worker answering`, async ({ fixture, context }) => {
    const { pin, now } = await hosted(fixture)
    const page = context.pages()[0] ?? await context.newPage()
    await page.clock.install({ time: now })
    await fixture.setStatus("/api/pin", 500)
    await open(page, fixture.origin, where === "on the map" ? eventPath(pin.id) : pinPath(pin.id))
    await expect.poll(() => fixture.requests).toContain("/api/pin")
    await expect(pinPage(page).heading(pin.title)).toHaveCount(0)
    await fixture.clearStatus("/api/pin")
    let ahead = 0
    await expect(async () => {
      if (ahead < 30_000) {
        await page.clock.fastForward(5_000)
        ahead += 5_000
      }
      await expect(pinPage(page).heading(pin.title)).toBeVisible({ timeout: 1_000 })
    }).toPass({ timeout: 20_000 })
  })

test("[PIN-13] the dialog that asks before deleting says how many are going", async ({ fixture, context }) => {
  const { host, pin } = await hosted(fixture)
  for (const guest of [someone(fixture.origin), someone(fixture.origin)])
    await guest.call("setGoing", pin.id, true)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, pinPath(pin.id))
  await expect(pinPage(page).going).toHaveText("Going · 2")
  await pinPage(page).delete.click()
  await expect(pinPage(page).dialog).toContainText("Delete this event?")
  await expect(pinPage(page).dialog).toContainText(/\b2\b/)
})

test("[PIN-15] the dialog that asks before deleting is named by its question", async ({ fixture, context }) => {
  const { host, pin } = await hosted(fixture)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, pinPath(pin.id))
  await pinPage(page).delete.click()
  await expect(pinPage(page).dialog).toContainText("Delete this event?")
  await expect(page.getByRole("dialog", { name: "Delete this event?" })).toBeVisible()
})

test("Keep, and Escape, leave an event as it was, and Delete takes it from everyone", async ({ fixture, context }) => {
  const { host, pin } = await hosted(fixture)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, pinPath(pin.id))
  const { dialog } = pinPage(page)
  await pinPage(page).delete.click()
  await dialog.getByRole("button", { name: "Keep" }).click()
  await expect(dialog).toBeHidden()
  await pinPage(page).delete.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  expect((await host.ask("pin", pin.id)).status).toBe(200)
  await pinPage(page).delete.click()
  await dialog.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(pinPage(page).gone).toBeVisible()
  expect((await host.ask("pin", pin.id)).status).toBe(204)
})

test("[PIN-16] each time's Mark, and its host's Set, says which time it's of", async ({ fixture, context, anotherContext }) => {
  const now = await workerNow(fixture.origin)
  const { host, pin } = await hosted(fixture, { times: timesFrom(now + HOUR, 3) })
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, pinPath(pin.id))
  await expect(pinPage(page).marks).toHaveCount(3)
  const { page: theirs } = await deviceOf(fixture, anotherContext(), host)
  await open(theirs, fixture.origin, pinPath(pin.id))
  await expect(pinPage(theirs).sets).toHaveCount(3)
  // A time as a row says it, "7:00", in each button's name
  await expect(page.getByRole("button", { name: /^(Mark|Works for me)\b.*\d{1,2}:\d\d/ })).toHaveCount(3)
  await expect(theirs.getByRole("button", { name: /^Set\b.*\d{1,2}:\d\d/ })).toHaveCount(3)
})

test("[PIN-19] an event's page left open shows another's mark once it's come back to", async ({ fixture, context }) => {
  const now = await workerNow(fixture.origin)
  const { pin } = await hosted(fixture, { times: timesFrom(now + HOUR, 3) })
  const guest = someone(fixture.origin)
  await guest.call("mark", pin.id, 0, true)
  const { page } = await deviceOf(fixture, context, guest)
  await open(page, fixture.origin, eventPath(pin.id))
  await expect(pinPage(page).times.first()).toContainText("1 can make it")
  await hide(page)
  await someone(fixture.origin).call("mark", pin.id, 0, true)
  await show(page)
  await expect(pinPage(page).times.first()).toContainText("2 can make it")
})

test("[PIN-20] a guest's Going on an event its host has deleted turns the page into the event being gone", async ({ fixture, context }) => {
  const { host, pin } = await hosted(fixture)
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, eventPath(pin.id))
  await expect(pinPage(page).going).toHaveText("Going · 0")
  await host.call("deletePin", pin.id)
  await pinPage(page).going.click()
  await expect(pinPage(page).gone).toBeVisible()
  await expect(pinPage(page).going).toHaveCount(0)
})

test("[PIN-21] a host who deletes an event is told it was deleted, and the map no longer marks it", async ({ fixture, context }) => {
  const { host, pin } = await hosted(fixture)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, eventPath(pin.id))
  await pinPage(page).delete.click()
  await pinPage(page).dialog.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(pinPage(page).gone).toBeVisible()
  expect((await host.ask("pin", pin.id)).status).toBe(204)
  if (hasTiles)
    await expect.poll(async () => (await measure(page, "focus")).box).toBeUndefined()
  await expect(sheet(page).panel).toContainText(/deleted/i)
})

test("[PIN-22] the link to edit an event since deleted says it's gone, to its host too", async ({ fixture, context }) => {
  const { host, pin } = await hosted(fixture)
  await host.call("deletePin", pin.id)
  const { page } = await deviceOf(fixture, context, host)
  await open(page, fixture.origin, urlOf({ kind: "edit", id: pin.id }))
  await expect(sheet(page).heading).toBeVisible()
  await expect(sheet(page).heading).toHaveText("This event is gone.")
})

for (const why of ["has been deleted", "can't be read"] as const)
  test(`[PIN-24] an event's link whose event ${why} still has a heading and a way to the map`, async ({ fixture, context }) => {
    const { host, pin } = await hosted(fixture)
    if (why === "has been deleted")
      await host.call("deletePin", pin.id)
    else
      await fixture.setStatus("/api/pin", 500)
    const { page } = await deviceOf(fixture, context)
    await open(page, fixture.origin, pinPath(pin.id))
    await expect.poll(() => fixture.requests).toContain("/api/pin")
    await expect(page.getByText("Loading the event…")).toHaveCount(0)
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await expect(page.locator(`a[href="/map/"]`)).toBeVisible()
  })

test("[PIN-11] the eleventh event of a day is refused in the limit's own words alone", async ({ fixture, context }) => {
  const host = someone(fixture.origin)
  const { page } = await deviceOf(fixture, context, host)
  const now = await workerNow(fixture.origin)
  for (let i = 0; i < 10; i++)
    await host.call("makePin", newPin(now))
  await open(page, fixture.origin, urlOf({ kind: "new", place: "Dimond Library" }))
  const form = eventForm(page)
  await form.what.fill("One more")
  await form.post.click()
  await expect(form.problem).toContainText("At most 10 events a day")
  await expect(form.problem).toHaveText("At most 10 events a day")
})

test.describe("with an answer held back", () => {
  // A route holds the answer, which a service worker in control would hide from WebKit
  test.use({ serviceWorkers: "block" })

  test("[PIN-10] Going is pressed and counted as it's tapped, before the Worker answers, and taps made meanwhile end as the last one meant", async ({ fixture, context }) => {
    const { pin } = await hosted(fixture)
    const guest = someone(fixture.origin)
    const { page } = await deviceOf(fixture, context, guest)
    let release = () => {}
    const held = new Promise<void>(resolve => release = resolve)
    const asked = await routed(page, "**/api/setGoing", async route => {
      await held
      await route.continue()
    })
    await open(page, fixture.origin, pinPath(pin.id))
    const { going } = pinPage(page)
    await expect(going).toHaveText("Going · 0")
    await going.click()
    await expect.poll(asked.fired).toBe(1)
    try {
      await expect(going).toHaveAttribute("aria-pressed", "true")
      await expect(going).toHaveText("Going · 1")
      // Three more taps while the first is still asked: four in all, an even number
      for (let tap = 0; tap < 3; tap++)
        await going.click({ force: true })
    }
    finally {
      release()
    }
    // Once every tap's answered: either the taps while pending were ignored, so it's going by the one request, or
    // each was heard, so it isn't
    await expect(going).not.toHaveAttribute("aria-busy", "true", { timeout: 10_000 })
    await expect.poll(async () => {
      const { isGoing } = await guest.call("pin", pin.id)
      return [isGoing, await going.getAttribute("aria-pressed")]
    }).toEqual(asked.fired() === 1 ? [true, "true"] : [false, "false"])
  })
})
