// Reminders' pushes in the service worker. Every push shows a notification, whatever goes wrong, as iOS revokes
// permission from a site whose push shows none (https://webkit.org/blog/12945/). The phone words it from what the
// Worker saw at the stop and the reminder it keeps (src/reminders/reminder.mts), and closes the reminder's earlier
// notification first, as Safari ignores tag (https://bugs.webkit.org/show_bug.cgi?id=258922). Tapping one opens the map.
// Shown, the push is kept as its reminder's last, and a class reminder goes on to its next visit (src/reminders/queue.mts),
// in one edit, and the Worker is sent what it hasn't answered, all before the push's work is done: the notification
// first, always; then the move, durable; then the sync

import * as v from "valibot"
import { Wake } from "../reminders/watch.mts"
import { type Kept, CANCELLED, FALLBACK, textOf } from "../reminders/reminder.mts"
import { Ask, askUrl, askedId, showAsk } from "../social/ask.mts"
import { slug } from "../shared/slug.mts"

type Extendable = { waitUntil(promise: Promise<unknown>): void }
type Shown = { tag: string, close(): void }
type PushLike = Extendable & { data: { json(): unknown } | null }
type ClickLike = Extendable & { notification: Shown }
type Window = { url: string, focus(): Promise<unknown> }

/** What the push handlers use of the service worker's global scope, so tests can hand it one of their own */
export type PushScope = {
  addEventListener(type: "push", listener: (event: PushLike) => void): void,
  addEventListener(type: "notificationclick", listener: (event: ClickLike) => void): void,
  registration: {
    showNotification(title: string, options: NotificationOptions & { renotify?: boolean }): Promise<void>,
    getNotifications(filter?: { tag?: string }): Promise<Shown[]>
  },
  clients: { matchAll(options: { type: "window" }): Promise<Window[]>, openWindow(url: string): Promise<unknown> },
  location: { origin: string }
}

/** The reminders the phone keeps, src/reminders/browser/store.mts and sync.mts in the service worker */
export type Store = {
  /** A reminder as kept now, or "cancelled" where a page cancelled it a moment ago and the Worker's still to hear */
  reminderOf(id: string): Promise<Kept | "cancelled" | undefined>
  /** Keeps a push as its reminder's last shown, and moves a class reminder on, in one edit against what's kept then (pushed in sync.mts) */
  pushed(wake: Wake): Promise<unknown>
  /** Sends the Worker what it hasn't answered (sync in store.mts) */
  sync(): Promise<unknown>
}

const ICON = "/icon-192.png"

export const startPush = (scope: PushScope, store: Store, now = () => Date.now() / 1000) => {
  const show = async ({ data }: PushLike) => {
    const json = data?.json()
    // An event set at a time asks those who marked it "Going?" (src/social/ask.mts)
    if (v.is(Ask, json)) {
      await showAsk(scope.registration, json, ICON)
      return
    }
    const pushed = v.parse(Wake, json)
    // Pushes can arrive out of order, so one older than the last shown shows the last again, and the newest is kept.
    // A push from before a class reminder moved on is of a visit gone by, which only says to look
    const standing = await store.reminderOf(pushed.reminder).catch(() => undefined)
    const kept = standing === "cancelled" ? undefined : standing
    const reminder = kept?.queue && pushed.at <= kept.queue.since ? undefined : kept
    const wake = reminder?.last && pushed.at < reminder.last.at ? reminder.last : pushed
    const { title, body } = standing === "cancelled" ? CANCELLED : textOf(wake, reminder, now())
    const tag = `reminder-${wake.reminder}`
    // Safari keeps every notification of a tag, so the one this replaces is closed first
    for (const notification of await scope.registration.getNotifications({ tag }).catch(() => []))
      notification.close()
    await scope.registration.showNotification(title, { body, tag, renotify: true, icon: ICON })
    await store.pushed(pushed).catch(() => {})
    await store.sync().catch(() => {})
  }

  // A push this worker can't read, as one of a shape it doesn't know, still shows something
  scope.addEventListener("push", event => {
    event.waitUntil(show(event).catch(() =>
      scope.registration.showNotification(FALLBACK.title, { body: FALLBACK.body, icon: ICON })
    ))
  })

  // An open map is brought up as it is, else one is opened on the reminder's trip, which it plans afresh; a laundry
  // machine's opens its room, or brings up the room open
  scope.addEventListener("notificationclick", event => {
    event.notification.close()
    const asked = askedId(event.notification.tag)
    if (asked !== undefined) {
      event.waitUntil(scope.clients.openWindow(askUrl(scope.location.origin, asked)))
      return
    }
    const id = event.notification.tag.replace(/^reminder-/, "")
    event.waitUntil((async () => {
      const standing = await store.reminderOf(id).catch(() => undefined)
      const room = typeof standing === "object" && standing.laundry ? `/laundry/${slug(standing.to.name)}/` : undefined
      const target = new URL(room ?? "/map/", scope.location.origin)
      const open = (await scope.clients.matchAll({ type: "window" })).find(window => new URL(window.url).pathname.startsWith(target.pathname))
      if (open)
        await open.focus()
      else
        await scope.clients.openWindow(room ? target.href : `${target.href}?reminder=${encodeURIComponent(id)}`)
    })())
  })
}
