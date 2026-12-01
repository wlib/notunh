/** @jsxImportSource bruh/browser */

// You, a page from the button in the search: what's yours, and who this device is to the Worker. Your reminders and
// the events that ask you "Going?" (Reminders.tsx), first. My courses, the
// sections saved as a week and a list (Courses.tsx); My calendar, the calendars imported here (Calendars.tsx); a UNH email, verified by a code, which lets you list events on
// everyone's map, and gets your things back on a device that's lost them; and your devices, linked by a code one
// shows and another approves, which shares one identity, and your things (src/shell/sync.mts), between them. A code
// emailed is typed back, or the email's link opens here: verified at once on the device that asked for it, and only
// once confirmed anywhere else, so a mail filter opening the link verifies nothing. Nothing here is required for
// anything else

import { flush, r } from "bruh/reactive"
import * as api from "../../social/browser/api.mts"
import { LINK_TTL, linkUrl, parseCode as parseLinkCode, shown } from "../../social/link.mts"
import { type Verified, CODE_TTL, RESEND_AFTER, parseCode, parseVerify } from "../../social/email.mts"
import { clockOf } from "../../shared/time.mts"
import { remembered } from "../../shell/state.mts"
import { encode, pathOf } from "../../social/qr.mts"
import { capture } from "../../shell/usage.tsx"
import { sync } from "../../shell/sync.mts"
import { state } from "../state/map.mts"
import { MyCalendar } from "./Calendars.tsx"
import { MyCourses } from "./Courses.tsx"
import { nowMs } from "./common.tsx"
import { ActivityRow } from "./Explore.tsx"
import { EventRow, Head } from "./Pages.tsx"
import { Asks, YourReminders } from "./Reminders.tsx"

/** The UNH address verified for this device's person, null for none, or undefined till the Worker's said */
export const verified = r<string | null | undefined>(undefined)

/**
 * Takes the address the Worker says is verified: with one, asks for the finals only it's told, and with none, forgets
 * any kept here
 */
const verifiedAs = (address: string | null) => {
  verified.value = address
  if (address)
    state.askFinals()
  else
    state.forgetFinals()
}

/** How often a device showing a code asks whether it's been approved */
const POLL_MS = 2000

/** What the page's fragment asked for: approving a code shown elsewhere, or verifying by an emailed code's link */
const asked = (() => {
  const hash = new URLSearchParams(location.hash.slice(1))
  const link = hash.get("link")
  const verify = hash.get("verify")
  if (link || verify)
    history.replaceState(history.state, "", location.pathname + location.search)
  if (link)
    return { kind: "link" as const, code: parseLinkCode(link) }
  const opened = parseVerify(verify)
  return opened && { kind: "verify" as const, ...opened }
})()

/** What the page was opened for, taken once by what answers it, so going back to You doesn't ask or verify again */
let unanswered = asked

const take = <K extends NonNullable<typeof asked>["kind"],>(kind: K) => {
  const taken = unanswered?.kind === kind ? unanswered as Extract<NonNullable<typeof asked>, { kind: K }> : undefined
  if (taken)
    unanswered = undefined
  return taken
}

/**
 * Asks the Worker which address this device's person has verified: once the page's state has started
 * (../index.tsx), as the finals are asked for or forgotten there, and as devices are linked
 */
export const refreshVerified = () =>
  void api.me().then(me => verifiedAs(me?.verified ?? null), () => {})

/** Linking merges both devices' people, either way round, so either side takes the other's things and address */
const takeMerged = () => {
  void sync()
  refreshVerified()
}

/** A code as a QR of its link, drawn as an SVG, and in letters */
const Code = ({ code }: { code: string }) => {
  const matrix = encode(linkUrl(location.origin, code))
  const size = matrix.size + 4
  return (
    <div class="link-code">
      <svg viewBox={`-2 -2 ${size} ${size}`} shape-rendering="crispEdges" role="img" aria-label={`QR code for ${shown(code)}`}>
        <rect x={-2} y={-2} width={size} height={size} fill="white" />
        <path d={pathOf(matrix)} fill="#23262e" />
      </svg>
      <strong class="code">{shown(code)}</strong>
    </div>
  )
}

/** What linking shares, as both devices say it */
const SHARED = "your courses, saves, and settings"

/** A code another device shows, approved here: what's said once it's linked, or why not */
const approving = async (code: string) => {
  const approved = await api.approve(code)
  if ("refused" in approved)
    return approved.refused
  capture("device_approved")
  takeMerged()
  return `Linked. That device shares ${SHARED} with this one now.`
}

/**
 * A code's QR, scanned with a camera, opens the map here: You, with this at its top, asking first, as linking gives
 * the device showing the code everything of yours, so only a deliberate tap does it
 */
const LinkAsked = () => {
  const code = take("link")?.code
  const isOpen = r(code !== undefined)
  const isBusy = r(false)
  const standing = r<string>()
  const link = () => {
    isBusy.value = true
    void approving(code!).then(said => standing.value = said, (error: Error) => standing.value = error.message).finally(() => isBusy.value = false)
  }
  return r(() => isOpen.value && code && (
    <section class="you-section you-ask" aria-label="Link a device">
      <h3 class="eyebrow">Link a device</h3>
      {() => standing.value
        ? <>
            <p class="notice" role="status">{standing.value}</p>
            <div class="field-row"><button type="button" class="button" onclick={() => isOpen.value = false}>Done</button></div>
          </>
        : <>
            <p>Link the device showing <strong>{shown(code)}</strong>? It'll share {SHARED}, and your UNH email, with this one.</p>
            <div class="field-row">
              <button type="button" class="button primary" disabled={isBusy} onclick={link}>Link that device</button>
              <button type="button" class="button" onclick={() => isOpen.value = false}>Not now</button>
            </div>
            <p class="muted">Only for your own device, in front of you. If you use notunh from your Home Screen, open it there and type the code under Devices instead.</p>
          </>
      }
    </section>
  ))
}

/**
 * Linking this device: a new one shows a code, saying what to do on the other, and says so once it's approved, which
 * it asks every couple of seconds and at once on coming back to the page; a device you already use types a code
 * another shows, or scans its QR (LinkAsked)
 */
const Devices = () => {
  const code = r<string>()
  const standing = r<string>()
  const typed = r("")
  let timer: ReturnType<typeof setInterval> | undefined
  /** Asks whether the code shown has been approved: every so often, and at once on coming back to this page, as from approving it on the other device */
  let check: (() => void) | undefined

  const stop = () => {
    clearInterval(timer)
    timer = undefined
    if (check)
      removeEventListener("focus", check)
    check = undefined
  }

  const show = () => {
    standing.value = undefined
    api.linkCode().then(({ code: made, expires }) => {
      code.value = made
      stop()
      check = () => api.linked(made).then(answer => {
        if (answer?.linked) {
          stop()
          code.value = undefined
          standing.value = "Linked. Your courses, saves, and settings from your other device are here now."
          capture("device_linked")
          takeMerged()
        }
        else if (!answer || Date.now() > expires) {
          stop()
          code.value = undefined
          standing.value = "The code expired before it was approved. Show a new one."
        }
      }, () => {})
      timer = setInterval(check, POLL_MS)
      addEventListener("focus", check)
    }, (error: Error) => standing.value = error.message)
  }

  const cancel = () => {
    stop()
    code.value = undefined
  }

  const approve = (event: Event) => {
    event.preventDefault()
    const parsed = parseLinkCode(typed.peek())
    if (!parsed)
      return standing.value = "A code is eight letters and digits."
    void approving(parsed).then(said => {
      standing.value = said
      if (said.startsWith("Linked."))
        typed.value = input.value = ""
    }, (error: Error) => standing.value = error.message)
  }

  const input: HTMLInputElement = <input type="text" inputmode="text" autocapitalize="characters" autocomplete="off" spellcheck={false} enterkeyhint="go" placeholder="ABCD-EFGH" aria-label="Code from another device" oninput={() => {
    typed.value = input.value
    standing.value = undefined
  }} />

  return (
    <section class="you-section">
      <h3 class="eyebrow">Devices</h3>
      {() => code.value
        ? <>
            <p><strong>On your other device:</strong> open notunh, go to You, and type this code under Devices, or scan it with the camera. It works for {LINK_TTL / 60_000} minutes.</p>
            <Code code={code.value} />
            <p class="muted">Waiting for it… This updates by itself once it's approved. <button type="button" class="go" onclick={cancel}>Cancel</button></p>
          </>
        : <>
            <p class="muted">Use notunh on another device too? Link them to share {SHARED}.</p>
            <p><strong>On the new device:</strong> show a code here.</p>
            <button type="button" class="button" onclick={show}>Show a code on this device</button>
            <p><strong>On the device you already use:</strong> scan the new one's code with the camera, or type it here.</p>
            <form class="field-row" onsubmit={approve}>
              {input}
              <button type="submit" class="button">Approve</button>
            </form>
          </>
      }
      {() => standing.value && <p class="notice" role="status">{standing.value}</p>}
    </section>
  )
}

/**
 * The UNH addresses this device has been sent a code for, each by when, as its clock says, kept for a code's life: so
 * the page comes back to the code it's waiting for after a reload, as from switching to Mail, and a code's link opened
 * here verifies at once, as nobody else could have asked for it here
 */
const sentHere = remembered<Record<string, number>>("email-sent", stored =>
  typeof stored === "object" && stored !== null ? Object.fromEntries(Object.entries(stored).filter(([address, at]) => typeof at === "number" && at > Date.now() - CODE_TTL && address.includes("@"))) : {})

/** When this device was last sent a code for an address, within that code's life */
const sentAt = (address: string) => {
  const at = sentHere.peek()[address]
  return at !== undefined && at > Date.now() - CODE_TTL ? at : undefined
}

/** The address of the code this device last asked for, still good, if it's asked for one */
const lastSent = (): string | undefined =>
  Object.entries(sentHere.peek()).filter(([, at]) => at > Date.now() - CODE_TTL).sort(([, a], [, b]) => b - a)[0]?.[0]

/** A wrong code, with the guesses it has left */
const wrongly = (refused: string, left?: number) =>
  left === undefined ? refused : `${refused}; ${left} ${left === 1 ? "try" : "tries"} left`

/**
 * Verifying a UNH address: a code is emailed, and typed back, or the email's link opened. The code goes to the
 * address shown, with Change to go back and send to another, so a code is always checked against the address it was
 * sent to. A link opened on the device that asked for it verifies at once; elsewhere it asks first, as it verifies the
 * device it's opened on
 */
const Email = () => {
  const opened = take("verify")
  const link = opened?.token === undefined ? undefined : { address: opened.address, token: opened.token }
  const resumed = opened ? undefined : lastSent()
  const address = r(opened?.address ?? resumed ?? "")
  /** The address the code to type was sent to, when, by the Worker's clock, and whether it was sent before */
  const sentTo = r<{ address: string, at?: number, again: boolean } | undefined>(
    opened?.code !== undefined ? { address: opened.address, again: false }
      : resumed ? { address: resumed, at: undefined, again: false }
      : undefined
  )
  const code = r(opened?.code ?? "")
  /** A link opened on a device that never asked for it, to verify here once confirmed */
  const toConfirm = r(link && sentAt(link.address) === undefined ? link : undefined)
  const isBusy = r(false)
  /** Whether sending to the address shown again waits a little, as the Worker would refuse it */
  const isCooling = r(false)
  const standing = r<string>()
  let cooling: ReturnType<typeof setTimeout> | undefined

  const failed = (error: Error) =>
    standing.value = error.message

  /** Takes the Worker's word that an address is verified here */
  const took = ({ verified: done, joined, already }: Verified) => {
    // Rooms asked about since are told their bookings' titles now, and the finals are
    verifiedAs(done)
    state.askAfresh()
    sentTo.value = undefined
    toConfirm.value = undefined
    code.value = ""
    const { [done]: _, ...rest } = sentHere.peek()
    sentHere.value = rest
    standing.value = joined ? "Your things are back." : already ? "Already verified." : undefined
    if (!already)
      capture("email_verified")
    void sync()
  }

  /** What a code or link was refused for, with the address's verification asked again where it may be done already */
  const refusedFor = (answer: { refused: string, left?: number }) => {
    standing.value = wrongly(answer.refused, answer.left)
    if (answer.refused === "That code was already used")
      refreshVerified()
  }

  const busy = <T,>(work: () => Promise<T>) => {
    if (isBusy.peek())
      return
    isBusy.value = true
    standing.value = undefined
    void work().catch(failed).finally(() => isBusy.value = false)
  }

  // Sending takes the Worker a few seconds, so the button says so meanwhile rather than seeming to need another tap
  const send = (to: string, again: boolean) => busy(async () => {
    const { at, again: after } = await api.sendCode(to)
    sentTo.value = { address: to.trim().toLowerCase(), at, again }
    sentHere.value = { ...sentHere.peek(), [to.trim().toLowerCase()]: Date.now() }
    code.value = ""
    codeInput.value = ""
    isCooling.value = true
    clearTimeout(cooling)
    cooling = setTimeout(() => isCooling.value = false, after - at)
    flush()
    codeInput.focus()
  })

  /** Sends a code to the address typed, or, where this device was sent one for it moments ago, waits for that */
  const sendTyped = (event: Event) => {
    event.preventDefault()
    const to = address.peek().trim().toLowerCase()
    const at = sentAt(to)
    if (at !== undefined && at > Date.now() - RESEND_AFTER) {
      sentTo.value = { address: to, at: undefined, again: false }
      flush()
      return codeInput.focus()
    }
    send(to, false)
  }

  const confirm = (event: Event) => {
    event.preventDefault()
    const typed = parseCode(code.peek())
    const to = sentTo.peek()?.address
    if (!typed || !to)
      return standing.value = "A code is six digits."
    busy(async () => {
      const answer = await api.verify(to, typed)
      if ("refused" in answer) {
        refusedFor(answer)
        codeInput.select()
        return
      }
      took(answer)
    })
  }

  const byLink = ({ address: to, token }: { address: string, token: string }) => busy(async () => {
    const answer = await api.verifyLink(to, token)
    if ("refused" in answer) {
      toConfirm.value = undefined
      return refusedFor(answer)
    }
    took(answer)
  })

  /** Back to the address, to send to another, with nothing of the code before */
  const change = () => {
    sentTo.value = undefined
    code.value = ""
    codeInput.value = ""
    standing.value = undefined
    // Shown at once, so focusing it is still the tap's, which brings up the keyboard on iOS
    flush()
    addressInput.focus()
    addressInput.select()
  }

  // A code's link opened on the device that asked for it is verified at once, as is one opened where that address is
  // verified already, which says so; anywhere else it asks first
  if (link && !toConfirm.peek())
    byLink(link)
  else if (link)
    void api.me().then(me => me?.verified === link.address && byLink(link), () => {})

  const addressInput: HTMLInputElement = <input type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck={false} enterkeyhint="send" required placeholder="you@unh.edu" aria-label="UNH email" value={address.peek()} oninput={() => {
    address.value = addressInput.value
    standing.value = undefined
  }} />
  // Only digits are kept, so a code pasted with spaces or dashes, or offered by the keyboard, is just the code
  const codeInput: HTMLInputElement = <input type="text" inputmode="numeric" autocomplete="one-time-code" enterkeyhint="done" maxlength={12} placeholder="6-digit code" aria-label="Code from the email" value={code.peek()} oninput={() => {
    const digits = codeInput.value.replace(/\D/g, "").slice(0, 6)
    if (digits !== codeInput.value)
      codeInput.value = digits
    code.value = digits
    standing.value = undefined
  }} />

  return (
    <section class="you-section">
      <h3 class="eyebrow">UNH email</h3>
      {() => verified.value
        ? <p>Verified as <strong>{verified.value}</strong>.</p>
        : toConfirm.value
        ? <div class="you-ask" role="group" aria-label="Verify from a link">
            <p>Verify <strong>{toConfirm.value.address}</strong> on this device? It didn't ask for this code, so go on only if that's your email.</p>
            <div class="field-row">
              <button type="button" class="button primary" disabled={isBusy} onclick={() => byLink(toConfirm.peek()!)}>Verify this device</button>
              <button type="button" class="button" onclick={() => toConfirm.value = undefined}>Not now</button>
            </div>
          </div>
        : <p class="muted">To see your exam rooms, post events for everyone, or get your things back on a new device.</p>
      }
      <form class="field-row" hidden={r(() => verified.value || toConfirm.value || sentTo.value ? true : undefined)} onsubmit={sendTyped}>
        {addressInput}
        <button type="submit" class="button" disabled={isBusy}>{() => isBusy.value ? "Sending…" : "Send code"}</button>
      </form>
      <div class="you-code" hidden={r(() => verified.value || toConfirm.value || !sentTo.value ? true : undefined)}>
        <p>
          {() => sentTo.value && <>
            {sentTo.value.again ? "Sent again to " : "Code sent to "}<strong>{sentTo.value.address}</strong>
            {sentTo.value.at === undefined ? "." : ` at ${clockOf(sentTo.value.at)}.`}
          </>}
          {" "}<button type="button" class="go" onclick={change}>Change</button>
        </p>
        <form class="field-row" onsubmit={confirm}>
          {codeInput}
          <button type="submit" class="button primary" disabled={isBusy}>Confirm</button>
        </form>
        <p class="muted">
          Check your inbox and spam, or open the email's link on this device. Each code works for {CODE_TTL / 60_000} minutes.
          {" "}<button type="button" class="go" disabled={r(() => isBusy.value || isCooling.value)} onclick={() => send(sentTo.peek()!.address, true)}>Send again</button>
        </p>
      </div>
      {() => standing.value && <p class="notice" role="status">{standing.value}</p>}
    </section>
  )
}

/** The sessions you've saved still to come, soonest first, and the activities you follow, when there are any */
const Saved = () =>
  r(() => {
    const saved = state.events.value.events.filter(event => state.isSessionSaved(event) && event.end > nowMs()).sort((a, b) => a.start - b.start)
    const followed = state.listings.value.filter(listing => state.isFollowing(listing.key))
    return <>
      {saved.length > 0 && <>
        <h2 class="eyebrow">Saved</h2>
        <ul class="rows">{saved.map(event => <EventRow event={event} day="" />)}</ul>
      </>}
      {followed.length > 0 && <>
        <h2 class="eyebrow">Following</h2>
        <ul class="rows">{followed.map(listing => <ActivityRow listing={listing} />)}</ul>
      </>}
    </>
  })

/**
 * You: this device, your reminders and asks, what you've saved, your courses, your calendars, your UNH email, and your
 * devices; a device's code or an email's link it was opened by first
 */
export const YouView = () => {
  const isVerifying = unanswered?.kind === "verify"
  return <>
    <Head title="You" />
    <p class="view-facts">{() => verified.value ? <>This device · <strong>{verified.value}</strong></> : "This device · no account"}</p>
    <LinkAsked />
    {isVerifying && <Email />}
    <YourReminders />
    <Asks />
    <Saved />
    <MyCourses />
    <MyCalendar />
    {!isVerifying && <Email />}
    <Devices />
  </>
}

/** Whether the page opened to approve or confirm something, which You should show at once */
export const isAsked = asked !== undefined
