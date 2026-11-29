// The service worker's entry, built to /sw.js (vite.config.mts), which pages register (src/shell/index.mts)

import { type Scope, start } from "./worker.mts"
import { type PushScope, startPush } from "./push.mts"
import { reminderOf, sync } from "../reminders/browser/store.mts"
import { pushed } from "../reminders/browser/sync.mts"
import type { Subscription } from "../reminders/watch.mts"

const { registration } = self as unknown as { registration: ServiceWorkerRegistration }

start(self as unknown as Scope)
startPush(self as unknown as PushScope, {
  reminderOf,
  pushed: wake => pushed(wake, Date.now() / 1000),
  // The Worker keeps the subscription it was last given, so it's sent the one the browser holds now, if any
  sync:   async () => sync((await registration.pushManager.getSubscription())?.toJSON() as Subscription | undefined)
})
