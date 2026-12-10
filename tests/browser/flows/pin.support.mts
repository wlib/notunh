// What the pins' specs share (pin*.browser.mts): people as the Worker knows them, each a device with an id and a
// secret, who make, mark, set, go to, report, and delete events by the Worker's procedures, as a page would, and whom a
// browser's context becomes by the cookie the Worker keeps a device in (worker/session.mts), so an event's host or a
// guest opens a page without filling the form first; the Worker's clock, which every spec of a run moves on and none
// can read but by a link code's expiry, and a context set to it, so "in an hour" is the same hour to both; and the
// event's page and the new event's form as page objects, by role and label

import { randomBytes } from "node:crypto"
import type { BrowserContext, Page } from "@playwright/test"
import { COOKIE, bearerOf } from "../../../worker/session.mts"
import { LINK_TTL } from "../../../src/social/link.mts"
import type { Pin, Time } from "../../../src/social/event.mts"
import { HOUR } from "../../../src/shared/time.mts"
import type { Fixture } from "../fixture.mts"
import { sheetOf } from "../support/camera.mts"
import { skewClock } from "../support/contexts.mts"

/** What a procedure answered: its status, and its value, none where it gave none or refused the request outright */
export type Answer<T> = { status: number, value: T | undefined, text: string }

/**
 * Someone with a device of their own, never seen before, who asks the Worker's procedures through the site's server
 * as a page of theirs would, and a browser's context made that device, by the Worker's cookie, before its first page
 */
export const someone = (origin: string) => {
  const credential = { device: randomBytes(12).toString("base64url"), secret: randomBytes(24).toString("base64url") }
  /** A procedure asked as this device, as bruh/rpc asks it: a POST of its arguments */
  const ask = async <T = unknown,>(name: string, ...args: unknown[]): Promise<Answer<T>> => {
    const response = await fetch(`${origin}/api/${name}`, {
      method:  "POST",
      headers: { authorization: bearerOf(credential), "content-type": "application/json" },
      body:    JSON.stringify(args)
    })
    const text = await response.text()
    return { status: response.status, value: response.status === 200 ? JSON.parse(text) as T : undefined, text }
  }
  /** A procedure's value, which it must have given */
  const call = async <T = Pin,>(name: string, ...args: unknown[]) => {
    const { status, value, text } = await ask<T>(name, ...args)
    if (status >= 300 || value !== undefined && Object(value).refused !== undefined)
      throw new Error(`${name} answered ${status}: ${text}`)
    return value as T
  }
  return {
    ...credential,
    ask,
    call,
    /** Makes a context this device, as the Worker's cookie keeps one whose storage was cleared, before any page of it loads */
    uses: (context: BrowserContext) =>
      context.addCookies([{ name: COOKIE, value: `${credential.device}.${credential.secret}`, url: `${origin}/api/`, httpOnly: true, sameSite: "Lax" }])
  }
}

export type Someone = ReturnType<typeof someone>

/** The Worker's clock as of now, which a run's specs move on (/__clock), by when a link code it makes just now expires */
export const workerNow = async (origin: string) =>
  (await someone(origin).call<{ expires: number }>("linkCode")).expires - LINK_TTL

/** Sets a context's pages to the Worker's clock, from before each loads, and gives the Worker's time as of now */
export const onWorkersClock = async (context: BrowserContext, origin: string) => {
  const now = await workerNow(origin)
  await skewClock(context, now - Date.now())
  return now
}

/** A context made someone's device, the one given or a new one's, on the Worker's clock, and its first page */
export const deviceOf = async (fixture: Fixture, context: BrowserContext | Promise<BrowserContext>, who = someone(fixture.origin)) => {
  const made = await context
  await onWorkersClock(made, fixture.origin)
  await who.uses(made)
  return { who, page: made.pages()[0] ?? await made.newPage() }
}

/** Times an hour long, two hours apart, from `from` */
export const timesFrom = (from: number, count = 1): Time[] =>
  Array.from({ length: count }, (_, i) => ({ start: from + 2 * i * HOUR, end: from + (2 * i + 1) * HOUR }))

let made = 0

/** An event as its host gives it, an hour from `now` unless told, under a new id and a title of its own */
export const newPin = (now: number, overrides: Partial<{ id: string, title: string, description: string, place: string, where: string, times: Time[], spots: number, visibility: "link" | "public" }> = {}) => ({
  id:          randomBytes(12).toString("base64url"),
  title:       `Pickup game ${++made}`,
  description: "Any level",
  place:       "Thompson Hall",
  where:       "by the steps",
  times:       timesFrom(now + HOUR),
  visibility:  "link" as const,
  ...overrides
})

/** An event's page, on the map or at its link, which share their parts (src/social/ui.tsx) */
export const pinPage = (page: Page) => ({
  heading: (title: string | RegExp) => page.getByRole("heading", { name: title }),
  /** Going as it reads, or Full */
  going:   page.getByRole("button", { name: /^(Going · \d+|Full$)/ }),
  /** A time's mark, marked or not, and for the host, Set */
  marks:   page.getByRole("button", { name: /^(Mark|Works for me)\b/ }),
  sets:    page.getByRole("button", { name: /^Set\b/ }),
  /** The times to pick from, each a row saying how many it works for */
  times:   page.getByRole("listitem").filter({ hasText: "can make it" }),
  /** The line that asks whoever marked the time set */
  asked:   page.getByText(/· Going\?$/),
  report:  page.getByRole("button", { name: "Report", exact: true }),
  edit:    page.getByRole("link", { name: "Edit", exact: true }),
  delete:  page.getByRole("button", { name: "Delete", exact: true }),
  dialog:  page.getByRole("dialog"),
  gone:    page.getByText("This event is gone."),
  directions: page.getByRole("button", { name: "Directions", exact: true }).or(page.getByRole("link", { name: "Directions", exact: true }))
})

/** The new event's form, and an event's as its host edits it (src/map/ui/NewEvent.tsx) */
export const eventForm = (page: Page) => {
  const panel = sheetOf(page)
  return {
    heading:  panel.getByRole("heading", { level: 1 }),
    what:     panel.getByLabel("What", { exact: true }),
    /** Where, a text field today, which PIN-03 would have a combobox */
    where:    panel.getByLabel("Where", { exact: true }),
    exactly:  panel.getByLabel("Where exactly"),
    places:   page.getByRole("listbox", { name: "Places" }),
    options:  page.getByRole("option"),
    /** The nth time's fields, the first the event's own and the rest "Another time", there whether or not they're shown */
    tomorrow: (n = 0) => panel.getByRole("button", { name: "Tomorrow", exact: true }).nth(n),
    day:      (n = 0) => panel.getByLabel("Other day").nth(n),
    start:    (n = 0) => panel.getByLabel("Start", { exact: true }).nth(n),
    end:      (n = 0) => panel.getByLabel("End", { exact: true }).nth(n),
    another:  panel.getByRole("button", { name: "+ Another time" }),
    details:  panel.getByLabel("Details"),
    spots:    panel.getByLabel("Spots"),
    post:     panel.getByRole("button", { name: "Post it" }),
    save:     panel.getByRole("button", { name: "Save", exact: true }),
    /** Why it wasn't posted */
    problem:  panel.getByRole("alert")
  }
}
