// The Worker's social procedures (worker/social.mts), called as this device: the same id and secret reminders use
// (src/reminders/browser/store.mts), made the first time a command is asked, so a pin, a mark, and a reminder are
// all one device's. Reads that need no device are asked as none where there's none yet, so the pin page works for
// anyone with the link. A refusal a person can expect, as "Full" or a wrong code, is the procedure's value,
// `{ refused }`, and any other a Refused (bruh/rpc), each with the Worker's own words, which the UI shows as they are.
// A mark comes with the phone's push subscription where it can have one, subscribed as reminders are
// (src/reminders/browser/push.mts), so the host setting that time asks it "Going?" (src/social/ask.mts). The rooms' bookings are read as a route of their own, shared at the edge, as a
// verified device is told their titles (worker/rooms.mts), and the finals, which only a verified device is told
// (worker/finals.mts)

import * as v from "valibot"
import { Refused } from "bruh/rpc"
import { Pin } from "../event.mts"
import { Booked } from "../../courses/bookings.mts"
import { Told } from "../../courses/finals.mts"
import type { Day } from "../../shared/time.mts"
import { device, deviceKept, fromCookie } from "../../reminders/browser/store.mts"
import { readied, subscribe } from "../../reminders/browser/push.mts"
import { readJson } from "../../shared/json.mts"
import { bearerOf } from "../../../worker/session.mts"
import { api } from "#api"

/** A command's call, made once this device has an id and secret, so the Worker knows it from then on */
const asDevice = async <T,>(call: () => Promise<T>) => {
  await device()
  return call()
}

/** A pin, or none, as the Worker answers, or a failure where its answer isn't a pin a page can show */
export const pin = (id: string) =>
  api.pin(id).then(found => {
    if (found && !v.is(Pin, found))
      throw new Error("That event couldn't be read. Try again in a minute.")
    return found
  })

/** A route of the Worker's own, asked as this device, if it has asked anything before, so the Worker knows who's reading */
const asThis = async (path: string) => {
  const kept = await deviceKept().catch(() => undefined)
  return fetch(path, { headers: kept ? { authorization: bearerOf({ device: kept.id, secret: kept.secret }) } : {} })
}

/** What's booked on a Durham day in the rooms to book, or in one, as this device may be told (worker/rooms.mts) */
export const bookedOn = async (day: Day, space?: string) => {
  const response = await asThis(`/api/rooms/${day}${space === undefined ? "" : `/${space}`}`)
  return response.status === 404 ? undefined : readJson(response, Booked)
}

/**
 * A term's finals, as only a device with a verified UNH address is told them (worker/finals.mts): null where this
 * device isn't one, and none where the term's aren't published yet
 */
export const finalsIn = async (term: string): Promise<Told | null | undefined> => {
  const response = await asThis(`/api/finals/${encodeURIComponent(term)}`)
  return response.status === 403 ? null : response.status === 404 ? undefined : readJson(response, Told)
}

/** The public pins on some Durham days from one */
export const pinsFrom = (day: string, days: number) =>
  api.pinsFrom(day, days)

/** An event as its host gives it, made or edited: one time, or up to three to pick from */
export type NewPin = Parameters<typeof api.makePin>[0]

/** Makes an event under the id the device made, so the same again is the same event */
export const makePin = (made: NewPin) =>
  asDevice(() => api.makePin(made))

/** Edits an event of this device's, refused where fewer spots than are going would be left, as a value */
export const editPin = ({ id, ...edited }: NewPin) =>
  asDevice(() => api.editPin(id, edited))

/** The events this device marked times of, still to have one set, which ask it "Going?" once one is; none for a device that's asked nothing */
export const asks = async () =>
  await deviceKept().catch(() => undefined) ? api.asks() : []

/** Going, or not, once the time is set; `{ refused: "Full" }` when every spot is taken */
export const setGoing = (id: string, going: boolean) =>
  asDevice(() => api.setGoing(id, going))

/**
 * Marks a time as working for this device, or unmarks it; called straight from a tap, for the permission prompt,
 * with what the page readied beforehand (prepare)
 */
export const mark = (id: string, time: number, marked: boolean) => {
  const ready = readied()
  const subscription = marked && ready && window.Notification?.permission !== "denied" ? subscribe(ready).catch(() => undefined) : Promise.resolve(undefined)
  // The subscription as the browser gives it, which the Worker checks
  return subscription.then(subscription => asDevice(() => api.mark(id, time, marked, subscription as Parameters<typeof api.mark>[3])))
}

/** The host sets one of the times, which asks those who marked it "Going?" */
export const setTime = (id: string, time: number) =>
  asDevice(() => api.setTime(id, time))

export const deletePin = (id: string) =>
  asDevice(() => api.deletePin(id))

export const report = (id: string) =>
  asDevice(() => api.report(id))

/**
 * Who this device is to the Worker, as itself where its storage or else its cookie keeps it (store.mts); none for a
 * device that's asked nothing, so is no one yet, or one the Worker no longer knows. Rejects where the Worker can't be
 * reached, as it can't say then that the device is no one
 */
export const me = async () => {
  if (!(await deviceKept().catch(() => undefined) ?? await fromCookie()))
    return undefined
  return api.me().catch((error: unknown) => {
    if (error instanceof Refused && error.status === 401)
      return undefined
    throw error
  })
}

/** A code for this device to show, for a device that has the identity to approve */
export const linkCode = () =>
  asDevice(() => api.linkCode())

/** Whether this device's code has been approved yet */
export const linked = (code: string) =>
  api.linked(code)

/** Approves a code shown by another device, which joins it to this device's person */
export const approve = (code: string) =>
  asDevice(() => api.approve(code))

export const sendCode = (address: string) =>
  asDevice(() => api.sendCode(address))

export const verify = (address: string, code: string) =>
  asDevice(() => api.verify(address, code))

/** Verifies this device by a code's link, opened here */
export const verifyLink = (address: string, token: string) =>
  asDevice(() => api.verifyLink(address, token))
