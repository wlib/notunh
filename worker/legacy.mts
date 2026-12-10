// The routes versions 3 and before called, kept while pages of theirs may still be open after a deploy (docs/rollout.md):
// each is this version's procedure, asked as the device the old request names by its id and bears the secret of,
// answered as the old route answered. A request is rewritten as the procedure's and run through the Worker itself, so
// its checks, limits and cookie are the procedure's own. Old reminder routes set or cancel one watch, each a command
// alone (`remindOnce`), and the old `/api/state` sends your things as `state` takes them. A refusal a procedure
// returns is answered as the old route threw it. Each old request is logged, to tell when none come any more

import { Hono } from "hono/tiny"
import type { Call, Worker } from "./procedure.mts"
import { statusOfRefusal } from "./social.mts"

/** The Worker, asked a request of its own, as the procedures' route answers it */
type Dispatch = (request: Request, c: Call) => Promise<Response> | Response

/** A refusal a procedure returns, as the old route answered it: its words as text, with their status and the cookie */
const asBefore = async (c: Call, answer: Response) => {
  if (answer.status !== 200 || !answer.headers.get("content-type")?.startsWith("application/json"))
    return answer
  const words: unknown = Object(await answer.clone().json()).refused
  const status = typeof words === "string" ? statusOfRefusal(words) : undefined
  if (typeof words !== "string" || status === undefined)
    return answer
  const headers = new Headers(answer.headers.getSetCookie().map(cookie => ["set-cookie", cookie]))
  if (words === "No such event") {
    const missing = await c.notFound()
    const combined = new Headers(missing.headers)
    for (const cookie of headers.getSetCookie())
      combined.append("set-cookie", cookie)
    return new Response(missing.body, { status: missing.status, statusText: missing.statusText, headers: combined })
  }
  return new Response(words, { status, headers })
}

export const legacy = (dispatch: Dispatch) => {
  const routes = new Hono<Worker>()

  /** A procedure asked as the device named, with the secret the old request bears, trailing undefined arguments left out */
  const asked = async (c: Call, name: string, args: unknown[], device?: unknown) => {
    console.log(`[legacy] ${c.req.method} ${new URL(c.req.url).pathname} as ${name}`)
    const secret = c.req.header("authorization")?.match(/^Bearer (\S+)$/)?.[1]
    const headers = new Headers({ "content-type": "application/json" })
    for (const name of ["cookie", "cf-connecting-ip"]) {
      const value = c.req.header(name)
      if (value)
        headers.set(name, value)
    }
    if (secret && typeof device === "string")
      headers.set("authorization", `Bearer ${device}.${secret}`)
    const given = args.slice(0, args.findLastIndex(arg => arg !== undefined) + 1)
    return dispatch(new Request(new URL(`/api/${name}`, c.req.url), { method: "POST", headers, body: JSON.stringify(given) }), c)
  }

  const social = async (c: Call, name: string, args: unknown[], device?: unknown) =>
    asBefore(c, await asked(c, name, args, device))

  /** A read: none was a 404 before, where a procedure answers 204 */
  const read = async (c: Call, name: string, args: unknown[]) => {
    const answer = await asked(c, name, args, c.req.query("device"))
    return answer.status === 204 ? c.notFound() : answer
  }

  /** A command that made something, answered 201 as the old route did */
  const made = async (answer: Promise<Response> | Response) => {
    const answered = await answer
    return answered.status === 200 ? new Response(answered.body, { status: 201, headers: answered.headers }) : answered
  }

  /** A command's body, the device that sends it among what it says */
  const body = async (c: Call) =>
    Object(await c.req.json().catch(() => ({}))) as Record<string, unknown> & { device?: unknown }

  /** A watch set or cancelled as the old routes did: 204 once taken, or 409 with why it was refused */
  const watch = (c: Call, device: unknown, command: unknown, subscription?: unknown) =>
    asked(c, "remindOnce", [command, subscription], device)

  // Reminders
  routes.get("/api/push/key", c => asked(c, "pushKey", []))
  routes.put("/api/reminders/:id", async c => {
    const { device, watch: watched, subscription } = await body(c)
    return watch(c, device, { kind: "set", id: c.req.param("id"), watch: watched }, subscription)
  })
  routes.delete("/api/reminders/:id", c => watch(c, c.req.query("device"), { kind: "cancel", id: c.req.param("id") }))
  routes.delete("/api/push/devices/:device", c => asked(c, "forgetDevice", [], c.req.param("device")))

  // Pins
  routes.post("/api/pins", async c => {
    const { device, ...pin } = await body(c)
    return made(social(c, "makePin", [pin], device))
  })
  routes.get("/api/pins", c => read(c, "pinsFrom", [c.req.query("day"), c.req.query("days") === undefined ? undefined : Number(c.req.query("days"))]))
  routes.get("/api/pins/:id", c => read(c, "pin", [c.req.param("id")]))
  routes.put("/api/pins/:id", async c => {
    const { device, ...edited } = await body(c)
    return social(c, "editPin", [c.req.param("id"), edited], device)
  })
  routes.delete("/api/pins/:id", async c => social(c, "deletePin", [c.req.param("id")], (await body(c)).device))
  routes.post("/api/pins/:id/going", async c => {
    const { device, going } = await body(c)
    return social(c, "setGoing", [c.req.param("id"), going], device)
  })
  routes.post("/api/pins/:id/marks", async c => {
    const { device, time, marked, subscription } = await body(c)
    return social(c, "mark", [c.req.param("id"), time, marked, subscription], device)
  })
  routes.post("/api/pins/:id/set", async c => {
    const { device, time } = await body(c)
    return social(c, "setTime", [c.req.param("id"), time], device)
  })
  routes.post("/api/pins/:id/reports", async c => social(c, "report", [c.req.param("id")], (await body(c)).device))

  // Linking, email, who's asking, and the device taken back from its cookie
  routes.post("/api/link", async c => made(asked(c, "linkCode", [], (await body(c)).device)))
  routes.post("/api/link/:code", async c => social(c, "approve", [c.req.param("code")], (await body(c)).device))
  routes.get("/api/link/:code", c => read(c, "linked", [c.req.param("code")]))
  routes.post("/api/email", async c => {
    const { device, address } = await body(c)
    return asked(c, "sendCode", [address], device)
  })
  routes.post("/api/email/verify", async c => {
    const { device, address, code } = await body(c)
    return social(c, "verify", [address, code], device)
  })
  routes.get("/api/me", c => read(c, "me", []))
  routes.get("/api/session", c => asked(c, "session", []))

  // Your things, as the old pages sent them: an object of what was written, where the procedure takes an array
  routes.post("/api/state", async (c, next) => {
    const sent: unknown = await c.req.raw.clone().json().catch(() => undefined)
    if (Array.isArray(sent) || typeof sent !== "object" || sent === null)
      return next()
    const { device, entries } = sent as { device?: unknown, entries?: unknown }
    const answer = await asked(c, "state", [entries], device)
    // Each entry as the old route answered it, its stamp alone
    const kept = answer.ok ? await answer.json() as Record<string, { value: unknown, at: number, by: string }> : undefined
    return kept ? Response.json({ entries: Object.fromEntries(Object.entries(kept).map(([key, { value, at, by }]) => [key, { value, at, by }])) }, { headers: { "cache-control": "no-store" } }) : answer
  })

  return routes
}
