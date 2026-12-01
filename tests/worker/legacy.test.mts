/// <reference types="node" />
// The routes pages of versions before still call while they're open after a deploy (worker/legacy.mts): each asked as
// the old page asked it (334e141's src/social/browser/api.mts, src/reminders/browser/api.mts, src/shell/sync.mts),
// the device's id in the body or query and its secret alone as the bearer token, and answered as the old route was,
// over this version's procedures, objects and documents, which a page of this version reads back

import { expect, vi, beforeEach } from "vitest"
import { test } from "@fast-check/vitest"
import { app } from "../../worker/api.mts"
import { Reminders } from "../../worker/reminders.mts"
import type { Env } from "../../worker/env.mts"
import type { Pin } from "../../src/social/event.mts"
import { d1 } from "./d1.mts"
import { durableNamespace } from "./durable.mts"
import { browser, vapidKeys } from "./webpush.mts"

const NOW = Date.UTC(2026, 9, 7, 16)
const WATCH = { at: NOW / 1000 + 3600, lead: 600 }

let env: Env
let objects: ReturnType<typeof durableNamespace<Reminders>>
let keys: { p256dh: string, auth: string }

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  const vapid = await vapidKeys()
  keys = (await browser()).keys
  objects = durableNamespace(state => new Reminders(state, env))
  env = { DB: d1(), ASSETS: { fetch: async () => new Response("", { status: 404 }) }, REMINDERS: objects.namespace, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey } as unknown as Env
})

/** A device of an old page: its id and secret, asking as the old page did */
const oldPage = (name: string) => {
  const id = name.padEnd(16, "_")
  const secret = `secret-of-${id}`
  /** A command: the device in the body, the secret alone as the bearer */
  const command = (method: string, path: string, body: Record<string, unknown> = {}) =>
    app.fetch(new Request(`https://notunh.app${path}`, { method, headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ device: id, ...body }) }), env)
  /** A read: the device in the query */
  const read = (path: string) =>
    app.fetch(new Request(`https://notunh.app${path}${path.includes("?") ? "&" : "?"}device=${id}`, { headers: { authorization: `Bearer ${secret}` } }), env)
  /** As this version's pages ask a procedure */
  const call = (name: string, ...args: unknown[]) =>
    app.fetch(new Request(`https://notunh.app/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${id}.${secret}`, "content-type": "application/json" }, body: JSON.stringify(args) }), env)
  return { id, secret, command, read, call }
}

test("an old page's write of your things is kept, the newer of each key, and read back by this version's sync, which takes the entries themselves", async () => {
  const old = oldPage("old")
  const sent = await old.command("POST", "/api/state", { entries: { "dining-hall": { value: "hoco", at: NOW - 10, by: "a" }, "parking-permit": { value: "commuter", at: NOW + 86_400_000, by: "a" } } })
  expect(sent.status).toBe(200)
  const { entries } = await sent.json() as { entries: Record<string, { value: unknown, at: number }> }
  // Each entry answered as the old route answered it, its stamp alone
  expect(entries["dining-hall"]).toEqual({ value: "hoco", at: NOW - 10, by: "a" })
  // A clock ahead is clamped, as the old route did
  expect(entries["parking-permit"]).toEqual({ value: "commuter", at: NOW, by: "a" })
  // An older write is kept no more than before, and nothing sent reads what's kept
  const older = await old.command("POST", "/api/state", { entries: { "dining-hall": { value: "philbrook", at: NOW - 20, by: "a" } } })
  expect((await older.json() as { entries: Record<string, { value: unknown }> }).entries["dining-hall"]?.value).toBe("hoco")
  const none = await old.command("POST", "/api/state", { entries: {} })
  expect(Object.keys((await none.json() as { entries: object }).entries).sort()).toEqual(["dining-hall", "parking-permit"])
  const state = await (await old.call("state", {})).json() as Record<string, { value: unknown }>
  expect(state["dining-hall"]?.value).toBe("hoco")
  // Without the secret, it's refused as before
  const stranger = await app.fetch(new Request("https://notunh.app/api/state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device: old.id, entries: {} }) }), env)
  expect(stranger.status).toBe(401)
})

test("an old page's reminder is set, refused and cancelled by the device's object as this version's pages tell it, and the device forgotten", async () => {
  const old = oldPage("old")
  expect(await (await app.fetch(new Request("https://notunh.app/api/push/key"), env)).json()).toEqual({ key: env.VAPID_PUBLIC_KEY })
  const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/old", keys }
  expect((await old.command("PUT", "/api/reminders/r1", { subscription, watch: WATCH })).status).toBe(204)
  /** The watches the device's object keeps, by id */
  const read = () =>
    Object.fromEntries((objects.objectOf(old.id).state.rows("reminders") as { id: string, state: string }[]).map(({ id, state }) => {
      const { at, lead, run } = JSON.parse(state) as typeof WATCH & { run?: unknown }
      return [id, { at, lead, run }]
    }))
  expect(read()).toEqual({ r1: WATCH })
  const far = await old.command("PUT", "/api/reminders/r2", { subscription, watch: { ...WATCH, at: NOW / 1000 + 30 * 86_400 } })
  expect(far.status).toBe(400)
  expect(await far.text()).toBe("Too far ahead")
  const cancelled = await app.fetch(new Request(`https://notunh.app/api/reminders/r1?device=${old.id}`, { method: "DELETE", headers: { authorization: `Bearer ${old.secret}` } }), env)
  expect(cancelled.status).toBe(204)
  expect(read()).toEqual({})
  expect((await old.command("PUT", "/api/reminders/r1", { subscription, watch: WATCH })).status).toBe(204)
  const forgotten = await app.fetch(new Request(`https://notunh.app/api/push/devices/${old.id}`, { method: "DELETE", headers: { authorization: `Bearer ${old.secret}` } }), env)
  expect(forgotten.status).toBe(204)
  expect(objects.objectOf(old.id).state.rows("sqlite_master")).toEqual([])
  // Another device's secret is refused
  const other = oldPage("other")
  expect((await old.command("PUT", "/api/reminders/r1", { subscription, watch: WATCH })).status).toBe(204)
  expect((await app.fetch(new Request(`https://notunh.app/api/reminders/r1?device=${old.id}`, { method: "DELETE", headers: { authorization: `Bearer ${other.secret}` } }), env)).status).toBe(403)
  expect((await app.fetch(new Request(`https://notunh.app/api/push/devices/${old.id}`, { method: "DELETE", headers: { authorization: `Bearer ${other.secret}` } }), env)).status).toBe(403)
  expect(read()).toEqual({ r1: WATCH })
})

test("an old page makes, reads, joins and reports a pin, links a device and reads who it is, as before", async () => {
  const host = oldPage("host")
  const guest = oldPage("guest")
  const start = NOW + 3_600_000
  const made = await host.command("POST", "/api/pins", { id: "pin-aaaaaaaaaaaaaaaa", title: "Tennis", description: "Bring a racket", place: "Field House", where: "the courts", times: [{ start, end: start + 3_600_000 }], visibility: "link" })
  expect(made.status, await made.clone().text()).toBe(201)
  const pin = await made.json() as Pin
  expect(pin).toMatchObject({ id: "pin-aaaaaaaaaaaaaaaa", yours: true })
  expect(await (await guest.read(`/api/pins/${pin.id}`)).json()).toMatchObject({ id: pin.id, yours: false })
  expect((await guest.read("/api/pins/pin-nonesuchnonesuch")).status).toBe(404)
  expect(await (await guest.command("POST", `/api/pins/${pin.id}/going`, { going: true })).json()).toMatchObject({ going: 1, isGoing: true })
  expect((await guest.command("POST", `/api/pins/${pin.id}/reports`)).status).toBe(200)
  const edited = await host.command("PUT", `/api/pins/${pin.id}`, { title: "Doubles", description: "", place: "Field House", where: "the courts", times: [{ start, end: start + 3_600_000 }], visibility: "link" })
  expect(await edited.json()).toMatchObject({ title: "Doubles" })
  // Linking: the guest shows a code, the host approves it, and the guest's code reads as linked
  const { code } = await (await guest.command("POST", "/api/link")).json() as { code: string }
  expect(await (await guest.read(`/api/link/${code}`)).json()).toMatchObject({ linked: false })
  expect(await (await host.command("POST", `/api/link/${code}`)).json()).toEqual({ linked: true })
  expect(await (await guest.read(`/api/link/${code}`)).json()).toMatchObject({ linked: true })
  expect((await host.read(`/api/link/${code}`)).status).toBe(404)
  const [me, them] = await Promise.all([host.read("/api/me"), guest.read("/api/me")].map(async answer => (await answer).json()))
  expect(me).toEqual(them)
  expect((await host.command("DELETE", `/api/pins/${pin.id}`)).status).toBe(204)
  // The device taken back from its cookie, renewed with the answer
  const session = await app.fetch(new Request("https://notunh.app/api/session", { headers: { cookie: `notunh-device=${host.id}.${host.secret}` } }), env)
  expect(await session.json()).toEqual({ device: host.id, secret: host.secret })
  expect(session.headers.get("set-cookie")).toContain(`notunh-device=${host.id}.${host.secret}`)
})

test("an old page is refused as before, with the status and words the old routes gave, as text, and the device's cookie renewed", async () => {
  const host = oldPage("host")
  const guests = [oldPage("guest-one"), oldPage("guest-two")]
  const start = NOW + 3_600_000
  const body = { id: "pin-bbbbbbbbbbbbbbbb", title: "Tennis", description: "", place: "Field House", where: "the courts", times: [{ start, end: start + 3_600_000 }], spots: 1, visibility: "link" }
  expect((await host.command("POST", "/api/pins", body)).status).toBe(201)
  expect((await guests[0].command("POST", `/api/pins/${body.id}/going`, { going: true })).status).toBe(200)
  const { code } = await (await host.command("POST", "/api/link")).json() as { code: string }
  env.ASSETS.fetch = async () => new Response("From the asset fallback", { status: 404, headers: { "content-type": "text/html" } })
  const missing = await guests[1].command("POST", "/api/pins/pin-nonesuchnonesuch/going", { going: true })
  expect([missing.status, await missing.text(), missing.headers.get("content-type")]).toEqual([404, "From the asset fallback", "text/html"])
  expect(missing.headers.getSetCookie()).toEqual([`notunh-device=${guests[1].id}.${guests[1].secret}; Max-Age=34560000; Path=/api/; HttpOnly; SameSite=Lax; Secure`])
  const refusals = [
    [guests[1].command("POST", `/api/pins/${body.id}/going`, { going: true }), 409, "Full"],
    [guests[1].command("PUT", `/api/pins/${body.id}`, body), 403, "Not your event"],
    [host.command("POST", "/api/pins", { ...body, id: "pin-cccccccccccccccc", times: [{ start: NOW + 200 * 86_400_000, end: NOW + 201 * 86_400_000 }] }), 400, "An event is for the coming weeks"],
    [host.command("POST", `/api/link/${code}`), 409, "That's this device's own code; approve it on your other device"],
    [host.command("POST", "/api/link/ABCD-EFGH"), 404, "No such code, or it's expired"],
    [host.command("POST", "/api/email/verify", { address: "host@unh.edu", code: "123456" }), 404, "No code sent from this device; send one"]
  ] as const
  for (const [answer, status, words] of refusals) {
    const refused = await answer
    expect([refused.status, await refused.text()]).toEqual([status, words])
    expect(refused.headers.get("content-type")).toBe("text/plain;charset=UTF-8")
    expect(refused.headers.get("set-cookie")).toContain("notunh-device=")
  }
})
