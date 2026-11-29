// The Worker's procedures (worker/api.mts) as a page or the service worker calls them, through bruh/rpc: each a POST
// of its arguments to /api/<name>, as this device where it keeps an id and secret (src/reminders/browser/store.mts),
// answered with what the procedure returns, or refused in the Worker's own words. `#api` is this module in the
// browser and the Worker's own module elsewhere (package.json), whose declarations give these their types
// (`npm run typecheck` emits them). A request that can't reach the Worker says so in words a page shows as they are

import { remote } from "bruh/rpc"
import type { Api } from "../../.types/worker/api.d.mts"
import { bearerOf } from "../../worker/session.mts"
import { deviceKept } from "../reminders/browser/store.mts"

export const api = remote<Api>("/api", {
  headers: async (): Promise<HeadersInit> => {
    const kept = await deviceKept().catch(() => undefined)
    return kept ? { authorization: bearerOf({ device: kept.id, secret: kept.secret }) } : {}
  },
  fetch: (input, init) => fetch(input, init).catch(() => {
    throw new Error(navigator.onLine ? "Couldn't reach notunh." : "You're offline.")
  })
})
