// What the sync and identity specs share (sync*.browser.mts): the Worker's mail, read as a person reads their inbox;
// its clock, moved on for a while and put back, as every spec of a run has the one Worker; devices linked and
// addresses verified by the Worker's procedures, as pages would, so a spec starts where its own steps begin
// (`someone` in pin.support.mts, whom a browser's context becomes by the Worker's cookie); and You's parts that
// support/app.mts hasn't, by role and label

import { randomBytes } from "node:crypto"
import type { BrowserContext, Page } from "@playwright/test"
import type { Fixture, Worker } from "../fixture.mts"
import { sheetOf } from "../support/camera.mts"
import { type Someone, someone } from "./pin.support.mts"

export type Mail = { to: string, subject: string, text: string }

/** Every email the Worker has sent to an address, oldest first */
export const inbox = async (worker: Worker, address: string) =>
  (await (await fetch(`${worker.origin}/__mail?all`)).json() as Mail[]).filter(({ to }) => to === address)

/** A code's email as its reader takes it: the six digits, and the fragment its link opens the map with */
export const codeOf = ({ subject, text }: Mail) =>
  ({ code: subject.slice(0, 6), fragment: text.match(/https:\/\/notunh\.app\/map\/(#verify=\S+)/)![1] })

/** The last code sent to an address, once it's been sent */
export const lastCode = async (worker: Worker, address: string) =>
  codeOf((await inbox(worker, address)).at(-1)!)

/** A UNH address nobody has, and no test before this one has used */
export const anAddress = () =>
  `test-${randomBytes(6).toString("hex")}@unh.edu`

/** Moves the Worker's clock on by `ms` */
export const moveWorker = (worker: Worker, ms: number) =>
  fetch(`${worker.origin}/__clock?by=${ms}`, { method: "POST" })

/**
 * The Worker's clock `ms` ahead while `f` runs, then back where it was, as the Worker is every spec's of the run.
 * Gives what `f` did
 */
export const withWorkerAhead = async <T,>(worker: Worker, ms: number, f: () => Promise<T>) => {
  await moveWorker(worker, ms)
  try {
    return await f()
  }
  finally {
    await moveWorker(worker, -ms)
  }
}

/** Two devices of one person, linked by a code the first shows and the second approves */
export const linkedPair = async (origin: string): Promise<[Someone, Someone]> => {
  const [first, second] = [someone(origin), someone(origin)]
  await link(first, second)
  return [first, second]
}

/** Links a device to another's person, by a code it shows and the other approves */
export const link = async (shows: Someone, approves: Someone) => {
  const { code } = await shows.call<{ code: string }>("linkCode")
  await approves.call("approve", code)
}

/** Verifies an address for a device's person, by the code the Worker emails it, and gives the address */
export const verify = async (worker: Worker, who: Someone, address = anAddress()) => {
  await who.call("sendCode", address)
  await who.call("verify", address, (await lastCode(worker, address)).code)
  return address
}

/** Writes a key of a device's person's things, stamped now, as a page of theirs sends it */
export const write = (who: Someone, key: string, value: unknown) =>
  who.call("state", { [key]: { at: Date.now(), by: who.device, value } }, Date.now())

/** A key of a device's person's things as the Worker keeps it, or null */
export const keptOf = async (who: Someone, key: string) =>
  (await who.call<Record<string, { value: unknown }>>("state", {}))[key]?.value ?? null

/** You's parts that support/app.mts's `you` hasn't: the code's step, the devices' codes, and your calendar's address */
export const account = (page: Page) => {
  const panel = sheetOf(page)
  return {
    /** The line under the heading: "This device · <address>" */
    facts:     panel.getByText(/^This device · /),
    /** The code's step: where it was sent, Confirm, Send again, and Change */
    sentTo:    panel.getByText(/^(Code sent|Sent again) to /),
    confirm:   panel.getByRole("button", { name: "Confirm", exact: true }),
    sendAgain: panel.getByRole("button", { name: "Send again", exact: true }),
    change:    panel.getByRole("button", { name: "Change", exact: true }),
    /** What a section last said of itself, by its words */
    said:      (words: string | RegExp) => panel.getByRole("status").filter({ hasText: words }),
    statuses:  panel.getByRole("status"),
    /** The code this device shows, as its QR is named: "QR code for ABCD-EFGH" */
    shown:     panel.getByRole("img", { name: /^QR code for / }),
    /** Another device's code, typed here */
    other:     panel.getByLabel("Code from another device"),
    approve:   panel.getByRole("button", { name: "Approve", exact: true }),
    /** A code scanned, asked about at the top */
    asked:     panel.getByRole("region", { name: "Link a device" }),
    /** Your calendar's address: the link a calendar app subscribes by, once there's one, and what makes one */
    subscribe: panel.getByRole("link", { name: "Subscribe", exact: true }),
    copyLink:  panel.getByRole("button", { name: "Copy link", exact: true }),
    newLink:   panel.getByRole("button", { name: "New link", exact: true })
  }
}

/** The code a device's You shows, once it shows one: "ABCD-EFGH" */
export const shownCode = async (page: Page) =>
  (await account(page).shown.getAttribute("aria-label"))!.replace("QR code for ", "")

/** The token of the calendar address You offers, once it offers one */
export const feedToken = async (page: Page) =>
  (await account(page).subscribe.getAttribute("href"))!.match(/\/feed\/([\w-]+)\.ics$/)![1]
