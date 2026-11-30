// The Worker's reminder procedures (worker/api.mts, docs/reminders.md) besides the sync of the watches (store.mts),
// each asked as the device by its id and secret (src/shell/api.mts): the key pushes are subscribed to with, and
// forgetting the device

import { fromBase64Url } from "../../shared/base64url.mts"
import { api } from "#api"

/** The Worker's VAPID public key, which pushes are subscribed to with */
export const key = async () =>
  fromBase64Url((await api.pushKey()).key)

/** Has the Worker forget the device and its reminders, as when pushes no longer reach the phone; one it can't reach is left, as the device's watches run out anyway */
export const forget = () =>
  api.forgetDevice().catch(() => {})
