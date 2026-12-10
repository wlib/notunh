// Who a device is, against the Worker's app: an emailed code's link and a device's code opened in a tab already on
// the map; a code shown on a device whose clock is wrong, and one the Worker has let expire; a verified device while
// the Worker can't say so; the code's step after a reload, and after going offline and back; a code typed with letters
// codes never have; and one device verifying while its linked other looks on. Each known bug is the right behavior,
// marked as failing by its id, after what already works. Devices are linked and addresses verified by the Worker's
// procedures (sync.support.mts), codes are read from its mail, and its clock is moved on and put back

import type { BrowserContext, Page } from "@playwright/test"
import { type Fixture, type Worker, open } from "../fixture.mts"
import { expect, phone, setOffline, show, skewClock, test } from "../support/contexts.mts"
import { sheet, you } from "../support/app.mts"
import { LINK_TTL } from "../../../src/social/link.mts"
import { CODE_TTL, RESEND_AFTER } from "../../../src/social/email.mts"
import { type Someone, deviceOf, someone, workerNow } from "./pin.support.mts"
import { account, anAddress, lastCode, linkedPair, moveWorker, shownCode, verify, withWorkerAhead } from "./sync.support.mts"

test.use({ ...phone, hasWorker: true })

const YOU = "/map/you"

/** You, sent a code for an address typed there, at the code's step */
const sentCode = async (page: Page, address: string) => {
  await you(page).email.fill(address)
  await you(page).sendCode.click()
  await expect(account(page).sentTo).toContainText(address)
}

//#region Links opened into a tab already on the map

test("[G-55] a device's code opened cold opens You, asking first, and links, and an emailed code's link opened cold on the device that asked verifies it", async ({ fixture, worker, context, anotherContext }) => {
  const { who, page } = await deviceOf(fixture, context)
  const other = someone(fixture.origin)
  const { code } = await other.call<{ code: string }>("linkCode")
  await open(page, fixture.origin, `/map/#link=${code}`)
  await expect(account(page).asked).toContainText("Link the device showing")
  await account(page).asked.getByRole("button", { name: "Link that device" }).click()
  await expect(account(page).asked.getByRole("status")).toContainText("Linked.")
  expect((await other.call<{ person: string }>("me")).person).toBe((await who.call<{ person: string }>("me")).person)
  expect(new URL(page.url()).hash).toBe("")

  const { who: asker, page: theirs } = await deviceOf(fixture, anotherContext())
  const address = anAddress()
  await asker.call("sendCode", address)
  await open(theirs, fixture.origin, `/map/${(await lastCode(worker!, address)).fragment}`)
  await expect(you(theirs).verified).toContainText(address)
  expect(new URL(theirs.url()).hash).toBe("")
})

test("[SYNC-02] an emailed code's link opened into a tab already on the map verifies it there, as a cold load does", async ({ fixture, worker, context }) => {
  const { who, page } = await deviceOf(fixture, context)
  const address = anAddress()
  await who.call("sendCode", address)
  const { fragment } = await lastCode(worker!, address)
  await open(page, fixture.origin, "/map/")
  await expect(you(page).open).toBeVisible()
  await page.evaluate(fragment => { location.hash = fragment }, fragment)
  await expect(you(page).verified).toContainText(address)
  expect(new URL(page.url()).hash).toBe("")
})

test("[SYNC-02] a device's code opened into a tab already on the map asks to link it there, as a cold load does", async ({ fixture, context }) => {
  const { page } = await deviceOf(fixture, context)
  const { code } = await someone(fixture.origin).call<{ code: string }>("linkCode")
  await open(page, fixture.origin, "/map/")
  await expect(you(page).open).toBeVisible()
  await page.evaluate(code => { location.hash = `#link=${code}` }, code)
  await expect(account(page).asked).toContainText("Link the device showing")
  expect(new URL(page.url()).hash).toBe("")
})

//#endregion

//#region A code shown

test("a code shown stays while it's waited on, is the Worker's, and is gone once approved, when the device says it's linked", async ({ fixture, context }) => {
  const { who, page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, YOU)
  await you(page).showCode.click()
  await expect(account(page).shown).toBeVisible()
  const code = await shownCode(page)
  await expect.poll(() => fixture.requests.filter(path => path === "/api/linked").length).toBeGreaterThan(0)
  await expect(account(page).shown).toBeVisible()
  expect(await who.call("linked", code)).toMatchObject({ linked: false })
  await someone(fixture.origin).call("approve", code)
  await expect(account(page).said(/^Linked\./)).toBeVisible()
  await expect(account(page).shown).toHaveCount(0)
})

test("[SYNC-03] a code shown on a device whose clock runs ten minutes fast stays for the Worker's two minutes", async ({ fixture, context }) => {
  const who = someone(fixture.origin)
  await skewClock(context, await workerNow(fixture.origin) - Date.now() + 10 * 60_000)
  await who.uses(context)
  const page = await context.newPage()
  await open(page, fixture.origin, YOU)
  await you(page).showCode.click()
  await expect(account(page).shown).toBeVisible()
  const code = await shownCode(page)
  // Asked after twice, or given up on as expired, while the Worker still has it as good
  const asked = fixture.requests.filter(path => path === "/api/linked").length
  await expect.poll(async () => await account(page).said(/expired/).count() > 0 || fixture.requests.filter(path => path === "/api/linked").length > asked + 1, { timeout: 10_000 }).toBe(true)
  expect(await who.call("linked", code)).toMatchObject({ linked: false })
  await expect(account(page).said(/expired/)).toHaveCount(0)
  await expect(account(page).shown).toBeVisible()
})

test("[SYNC-03] a code the Worker has let expire is said to have expired on the device showing it, whose own clock is behind", async ({ fixture, worker, context }) => {
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, YOU)
  await you(page).showCode.click()
  await expect(account(page).shown).toBeVisible()
  const code = await shownCode(page)
  await withWorkerAhead(worker!, LINK_TTL + 1000, async () => {
    // The Worker refuses it now
    expect((await someone(fixture.origin).ask("approve", code)).value).toEqual({ refused: "That code expired; show a new one" })
    // Asked after once more, which the Worker answers that it's expired, and the device stops asking
    const asked = fixture.requests.filter(path => path === "/api/linked").length
    await expect.poll(() => fixture.requests.filter(path => path === "/api/linked").length).toBeGreaterThan(asked)
    await expect(account(page).said("The code expired before it was approved. Show a new one.")).toBeVisible()
  })
})

test("[SYNC-08] a code typed with letters no code has is refused saying which aren't used", async ({ fixture, context }) => {
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, YOU)
  // One of the wrong length is no code
  await account(page).other.fill("ABCD")
  await account(page).approve.click()
  await expect(account(page).said("A code is eight letters and digits.")).toBeVisible()
  await account(page).other.fill("0O1I-LLLL")
  await account(page).approve.click()
  await expect(account(page).statuses.filter({ hasText: /code/i })).toBeVisible()
  await expect(account(page).said(/\b0\b.*\bO\b.*\b1\b.*\bI\b.*\bL\b|aren't used|never used/)).toBeVisible()
})

test("[SYNC-09] a code shown is shown again after a reload, or another is with the first no longer good", async ({ fixture, persistentContext }) => {
  const { page } = await deviceOf(fixture, persistentContext)
  await open(page, fixture.origin, YOU)
  await you(page).showCode.click()
  await expect(account(page).shown).toBeVisible()
  const code = await shownCode(page)
  await page.reload()
  await expect(sheet(page).heading).toHaveText("You")
  await expect(account(page).shown).toBeVisible()
  const again = await shownCode(page)
  if (again !== code)
    expect((await someone(fixture.origin).ask("approve", code)).value).toHaveProperty("refused")
})

//#endregion

//#region A UNH address

test("[G-54] Send again waits half a minute from the send, and a code typed back verifies the address, which the device then says is its", async ({ fixture, worker, context }) => {
  const { page } = await deviceOf(fixture, context)
  const address = anAddress()
  await open(page, fixture.origin, YOU)
  await expect(account(page).facts).toHaveText("This device · no account")
  await sentCode(page, address)
  // Focus is on the code's field, and sending again waits
  await expect(you(page).code).toBeFocused()
  await expect(account(page).sendAgain).toBeDisabled()
  await you(page).code.fill((await lastCode(worker!, address)).code)
  await account(page).confirm.click()
  await expect(you(page).verified).toContainText(address)
  await expect(account(page).facts).toHaveText(`This device · ${address}`)
})

test("[SYNC-04] a verified device whose Worker can't say who it is shows the address it last knew, or none, and never that it has no account", async ({ fixture, worker, persistentContext }) => {
  const { who, page } = await deviceOf(fixture, persistentContext)
  const address = await verify(worker!, who)
  await open(page, fixture.origin, YOU)
  await expect(account(page).facts).toHaveText(`This device · ${address}`)
  await fixture.setStatus("/api/me", 500)
  const asked = fixture.requests.filter(path => path === "/api/me").length
  await page.reload()
  await expect(sheet(page).heading).toHaveText("You")
  await expect.poll(() => fixture.requests.filter(path => path === "/api/me").length).toBeGreaterThan(asked)
  await expect(account(page).facts).not.toContainText("no account")
  await expect(you(page).sendCode).toBeHidden()
})

test("[SYNC-05] after a reload at the code's step, Send again still waits out the half minute from the send", async ({ fixture, persistentContext }) => {
  const { page } = await deviceOf(fixture, persistentContext)
  const address = anAddress()
  await open(page, fixture.origin, YOU)
  await sentCode(page, address)
  await expect(account(page).sendAgain).toBeDisabled()
  await page.reload()
  // The page comes back to the code it's waiting for
  await expect(account(page).sentTo).toContainText(address)
  await expect(account(page).sendAgain).toBeDisabled()
})

test("[SYNC-06] after a reload, the code's step is the address it last showed, not the one last sent to", async ({ fixture, persistentContext }) => {
  const { page } = await deviceOf(fixture, persistentContext)
  const [first, second] = [anAddress(), anAddress()]
  await open(page, fixture.origin, YOU)
  await sentCode(page, first)
  await account(page).change.click()
  await sentCode(page, second)
  await account(page).change.click()
  // Back to the first within its half minute, which waits for the code already sent
  await sentCode(page, first)
  await page.reload()
  await expect(account(page).sentTo).toBeVisible()
  await expect(account(page).sentTo).toContainText(first)
})

test("[SYNC-07] You're offline. is gone once the connection is back", async ({ fixture, context }) => {
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, YOU)
  await sentCode(page, anAddress())
  await setOffline(context, fixture, true)
  await you(page).code.fill("123456")
  await account(page).confirm.click()
  await expect(account(page).said("You're offline.")).toBeVisible()
  await setOffline(context, fixture, false)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true)
  await expect(account(page).said("You're offline.")).toHaveCount(0)
})

test("[PIN-11] the ninth code to an address in an hour is refused in the limit's own words alone", async ({ fixture, context }) => {
  const { page } = await deviceOf(fixture, context)
  const address = anAddress()
  // Eight people ask for it first
  for (let i = 0; i < 8; i++)
    await someone(fixture.origin).call("sendCode", address)
  await open(page, fixture.origin, YOU)
  await you(page).email.fill(address)
  await you(page).sendCode.click()
  await expect(account(page).statuses.filter({ hasText: "Too many codes sent to that address" })).toBeVisible()
  await expect(account(page).statuses.filter({ hasText: "Too many codes sent to that address" })).toHaveText(/^Too many codes sent to that address; try again in \d+ min$/)
})

test("[SYNC-10] an address verified on one device shows on its linked other, left open on You, once that's come back to", async ({ fixture, worker, context, anotherContext }) => {
  const [first, second] = await linkedPair(fixture.origin)
  const { page } = await deviceOf(fixture, context, first)
  const { page: other } = await deviceOf(fixture, anotherContext(), second)
  const address = anAddress()
  await open(other, fixture.origin, YOU)
  await expect(account(other).facts).toHaveText("This device · no account")
  await open(page, fixture.origin, YOU)
  await sentCode(page, address)
  await you(page).code.fill((await lastCode(worker!, address)).code)
  await account(page).confirm.click()
  await expect(you(page).verified).toContainText(address)
  // The other's person holds it, as the Worker says
  expect(await second.call("me")).toMatchObject({ verified: address })
  await show(other)
  await expect(you(other).verified).toContainText(address)
})

//#endregion

//#region Codes by the Worker's clock, in the words docs/social.md gives

/** A device's page on You at the code's step for an address, and the code the Worker sent */
const waiting = async (fixture: Fixture, worker: Worker, context: BrowserContext, who?: Someone) => {
  const { who: asker, page } = await deviceOf(fixture, context, who)
  const address = anAddress()
  await open(page, fixture.origin, YOU)
  await sentCode(page, address)
  return { asker, page, address, ...await lastCode(worker, address) }
}

/** Types a code at the code's step and confirms it */
const confirm = async (page: Page, code: string) => {
  await you(page).code.fill(code)
  await account(page).confirm.click()
}

test("[G-54] a code typed a minute before its fifteen are up verifies, and one typed a minute after says it expired", async ({ fixture, worker, context, anotherContext }) => {
  const early = await waiting(fixture, worker!, context)
  const late = await waiting(fixture, worker!, await anotherContext())
  await withWorkerAhead(worker!, CODE_TTL - 60_000, async () => {
    await confirm(early.page, early.code)
    await expect(you(early.page).verified).toContainText(early.address)
    await moveWorker(worker!, 120_000)
    try {
      await confirm(late.page, late.code)
      await expect(account(late.page).said("That code expired; send a new one")).toBeVisible()
      await expect(you(late.page).verified).toHaveCount(0)
    }
    finally {
      await moveWorker(worker!, -120_000)
    }
  })
})

test("[G-54] five wrong guesses are each told how many are left, then that there are too many, and the right code no longer works", async ({ fixture, worker, context }) => {
  const { page, code } = await waiting(fixture, worker!, context)
  const wrong = code === "000000" ? "111111" : "000000"
  for (const left of [4, 3, 2, 1]) {
    await confirm(page, wrong)
    await expect(account(page).said(`Not the code; ${left} ${left === 1 ? "try" : "tries"} left`)).toBeVisible()
  }
  await confirm(page, wrong)
  await expect(account(page).said("Too many tries; send a new code")).toBeVisible()
  await confirm(page, code)
  await expect(account(page).said("Too many tries; send a new code")).toBeVisible()
  await expect(you(page).verified).toHaveCount(0)
})

test("[G-54] a code for one address typed for another says so and spends no guess", async ({ fixture, worker, context }) => {
  const { page, code } = await waiting(fixture, worker!, context)
  const other = anAddress()
  await account(page).change.click()
  await sentCode(page, other)
  await confirm(page, code)
  await expect(account(page).said("That code is for another address")).toBeVisible()
  // The other's own code still takes all five guesses but this page's none: it verifies
  await confirm(page, (await lastCode(worker!, other)).code)
  await expect(you(page).verified).toContainText(other)
})

test("[G-54] Send again waits at 29 seconds from the send, and at 31 sends again, by the page's clock and the Worker's", async ({ fixture, worker, context }) => {
  const who = someone(fixture.origin)
  await who.uses(context)
  const page = await context.newPage()
  // Timers too, so the half minute is stepped through
  await page.clock.install({ time: await workerNow(fixture.origin) })
  const address = anAddress()
  await open(page, fixture.origin, YOU)
  await sentCode(page, address)
  await page.clock.fastForward(RESEND_AFTER - 1000)
  await expect(account(page).sendAgain).toBeDisabled()
  await withWorkerAhead(worker!, RESEND_AFTER + 1000, async () => {
    await page.clock.fastForward(2000)
    await expect(account(page).sendAgain).toBeEnabled()
    await account(page).sendAgain.click()
    await expect(account(page).sentTo).toHaveText(new RegExp(`^Sent again to ${address}`))
  })
  await expect(account(page).statuses.filter({ hasText: /answered \d{3}/ })).toHaveCount(0)
})

test("[G-54] an emailed code's link opened on a stranger's device is refused there in the Worker's words, keeps the address to send a code to, and still verifies the device that asked", async ({ fixture, worker, context, anotherContext }) => {
  const asker = someone(fixture.origin)
  const address = anAddress()
  await asker.call("sendCode", address)
  const { fragment } = await lastCode(worker!, address)
  const { page } = await deviceOf(fixture, context)
  await open(page, fixture.origin, `/map/${fragment}`)
  await expect(account(page).said("This link was sent from another device; send a code from this one")).toBeVisible()
  await expect(you(page).email).toHaveValue(address)
  await expect(you(page).verified).toHaveCount(0)
  const { page: theirs } = await deviceOf(fixture, anotherContext(), asker)
  await open(theirs, fixture.origin, `/map/${fragment}`)
  await expect(you(theirs).verified).toContainText(address)
})

//#endregion

//#region Linking, in the words docs/social.md gives

test("[G-53] a device's own code, a code used, one of a device already linked, and one expired are each refused in the Worker's words, never as a status", async ({ fixture, worker, context }) => {
  const { who, page } = await deviceOf(fixture, context)
  const approve = async (code: string) => {
    await account(page).other.fill(code)
    await account(page).approve.click()
  }
  await open(page, fixture.origin, YOU)
  // Its own
  const { code: own } = await who.call<{ code: string }>("linkCode")
  await approve(own)
  await expect(account(page).said("That's this device's own code; approve it on your other device")).toBeVisible()
  // Another's, which links, and then is of a device already linked
  const other = someone(fixture.origin)
  const { code } = await other.call<{ code: string }>("linkCode")
  await approve(code)
  await expect(account(page).said(/^Linked\. That device shares/)).toBeVisible()
  await approve(code)
  await expect(account(page).said("Already linked; that device has your things")).toBeVisible()
  // Used, to anyone else
  const stranger = someone(fixture.origin)
  expect((await stranger.ask("approve", code)).value).toEqual({ refused: "That code was already used" })
  // Expired, by the Worker's clock
  const { code: late } = await someone(fixture.origin).call<{ code: string }>("linkCode")
  await withWorkerAhead(worker!, LINK_TTL, async () => {
    await approve(late)
    await expect(account(page).said("That code expired; show a new one")).toBeVisible()
  })
  // And one that never was
  await approve("ABCD-EFGH")
  await expect(account(page).said("No such code, or it's expired")).toBeVisible()
  await expect(account(page).statuses.filter({ hasText: /answered \d{3}/ })).toHaveCount(0)
  // A wrong secret is no device's
  const answer = await fetch(`${fixture.origin}/api/state`, { method: "POST", headers: { authorization: `Bearer ${who.device}.not-its-secret-at-all-not-at-all`, "content-type": "application/json" }, body: "[{}]" })
  expect(answer.status).toBe(401)
})

//#endregion
