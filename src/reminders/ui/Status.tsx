/** @jsxImportSource bruh/browser */

// What a reminder's status says (src/reminders/status.mts), wherever it's shown: the line under a reminder's row,
// nothing while it's set; and how this phone stands for reminders, once, at the top of a list or in the sheet, with
// what fixes it: turning notifications on again, or, on iPhone in Safari, the three steps to the Home Screen app

import type { BruhChild } from "bruh/browser"
import type { Reach, Status } from "../status.mts"
import { Icon } from "../../shell/ui.tsx"

/** Where notifications are turned on again: an iPhone's Settings, or else the browser's own for the site */
export const settingsOf = () =>
  "standalone" in navigator ? "Settings › Notifications › notunh" : "your browser's settings for this site"

/** A status line: lit for what's fine, or warned of, with what to do under its first words */
export const StatusLine = ({ isWarned, children }: { isWarned?: boolean, children: BruhChild }) =>
  <div class={isWarned ? "remind-status warn" : "remind-status"} role="status">
    <Icon name={isWarned ? "warn" : "check"} />
    <div>{children}</div>
  </div>

/** On iPhone in Safari, pushes come only to the Home Screen app, so the steps there */
export const InstallSteps = () =>
  <>
    <strong>iPhone sends reminders only to the Home Screen app.</strong>
    <ol>
      <li>Tap Share <span class="muted">(the square with the arrow)</span>.</li>
      <li>Tap Add to Home Screen.</li>
      <li>Open notunh from there and tap Remind me again.</li>
    </ol>
  </>

/** Why pushes don't reach this phone, said once, with how to fix it, or none where they do, or a tap will ask */
export const Unreachable = ({ reach, what = "these" }: { reach: Reach, what?: string }) =>
  reach === "denied"  ? <StatusLine isWarned><strong>Notifications are off for notunh,</strong> so {what} won't arrive. Turn them on in {settingsOf()}.</StatusLine> :
  reach === "install" ? <StatusLine isWarned><InstallSteps /></StatusLine> :
  reach === "none"    ? <StatusLine isWarned><strong>This browser can't get reminders.</strong></StatusLine> :
                        null

/** A kept reminder's status as its row says it: nothing while it's set, else why not, warned of */
export const StatusText = ({ status }: { status: Status }) =>
  status.kind === "set" ? null :
  <span class="remind-status-text warn">
    <Icon name="warn" />
    {status.kind === "pending" ? " Not sent yet · sends when online" : status.kind === "off" ? " Won't arrive" : ` ${status.reason}`}
  </span>
