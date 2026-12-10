// Someone's own calendar, read for them (src/courses/imported.mts): a file is read where it is, and a feed's address
// is asked from this browser where its host lets a page read it, else through the Worker (worker/calendar.mts), which
// hands it straight back, as Canvas', Google's and Outlook's feeds say nothing to a page of another site. The
// address is a secret of theirs, so it goes in a request's body, never its address, and is kept only on this device.
// The Worker's answer is asked as its procedures are (src/shell/api.mts), so one that isn't a calendar, as a captive
// portal's sign-in page, is a failure, never kept

import { askWorker } from "../../shell/api.mts"

/** Whether a text is a calendar file */
const isCalendar = (text: string) =>
  /^﻿?\s*BEGIN:VCALENDAR/i.test(text)

/**
 * A feed's address as it's asked for and kept: https, as webcal means. None for anything else, which is never asked
 * for, as words typed in place of an address would be asked of this site, and kept in its logs
 */
export const addressOf = (typed: string) => {
  try {
    const url = new URL(typed.trim().replace(/^webcals?:/i, "https:"))
    return url.protocol === "https:" ? url : undefined
  }
  catch {
    // Not an address
  }
}

/** A calendar's text from its address, or an error saying why not in words a page shows as they are */
export const fetchCalendar = async (url: string): Promise<string> => {
  const direct = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" })
    .then(response => response.ok ? response.text() : undefined, () => undefined)
  if (direct !== undefined && isCalendar(direct))
    return direct
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) }
  const response = await askWorker("/api/calendar/fetch", init, (_, text) => isCalendar(text))
  const text = await response.text()
  if (!response.ok)
    throw new Error(text || "That calendar couldn't be read.")
  return text
}

/** A calendar file's text, or an error where it isn't one */
export const readCalendar = async (file: File): Promise<string> => {
  const text = await file.text()
  if (!isCalendar(text))
    throw new Error("That file isn't a calendar.")
  return text
}
