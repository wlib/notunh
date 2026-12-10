/** @jsxImportSource bruh/browser */

// An event's page at its link (p/index.html.tsx): the event as the Worker has it, for anyone with the link, with no
// account and no install, as a light page that opens in a story's browser. Its pieces are the map's event page's
// (ui.tsx): the times to pick while its time is unset, and once set, Going. Directions and Remind need the map's
// planner, so they're the event on the map. It's read as `following` reads it (ui.tsx), and while there's no event
// to show, gone or not yet read, the page keeps its head and a way to the map

import "../shell/index.mts"
import "../shell/page.css"
import "./pin.css"

import { r } from "bruh/reactive"
import { mount } from "bruh/browser"
import type { Pin } from "./event.mts"
import { urlOf } from "../map/link.mts"
import { isUnset } from "./marks.mts"
import * as api from "./browser/api.mts"
import { share } from "./story.mts"
import { Asked, Going, Moderate, SHARED, Times, acting, following } from "./ui.tsx"
import { isSameJson } from "../shell/state.mts"
import { AppTitle } from "../shell/ui.tsx"
import { Counted, DayTimeRange } from "../shell/intl.tsx"

const id = decodeURIComponent(location.pathname.split("/")[2] ?? "")

/** Opened from an ask, tapped, which answers Going */
const isAnswering = location.hash === "#going"
if (isAnswering)
  history.replaceState(null, "", location.pathname + location.search)

/** The pin shown, the same one for as long as it says the same, so a read that changed nothing draws nothing again */
const pin = r<Pin | undefined>(undefined, { isEqual: isSameJson })
/** What's said of the event once it's gone, as read, or as it went while shown */
const gone = r<string>()
/** Why the pin's last read failed, while it's failing */
const failure = r<string>()
/** What came of something done on the page */
const notice = r<string>()

/** Tapping the ask was the answer, once the pin's first read, unless it's already given or there's no spot */
let isToAnswer = isAnswering

const read = following(
  id,
  found => {
    pin.value = found
    gone.value = found ? undefined : "No such event, or it's gone."
    failure.value = undefined
    if (found && isToAnswer) {
      isToAnswer = false
      if (!isUnset(found) && !found.isGoing)
        act(() => api.setGoing(found.id, true))()
    }
  },
  error => failure.value = error.message
)

const { act, isActing } = acting({
  shown: () => pin.peek(),
  show:  shown => pin.value = shown ?? undefined,
  told:  told => pin.value = told,
  gone:  () => gone.value = "This event is gone. It may have ended, or been taken down.",
  say:   words => notice.value = words,
  read
})

/** The page's head, the app's name leading home over what's shown */
const Top = () =>
  <header class="pin-head">
    <AppTitle page="Event" />
  </header>

/** What's said where there's no event to show, with the way to the map */
const Without = ({ children }: { children: string }) =>
  <>
    <Top />
    <p>{children}</p>
    <p><a href="/map/">Open the map</a></p>
  </>

const Page = ({ pin }: { pin: Pin }) => {
  const unset = isUnset(pin)
  return <>
    <header class="pin-head">
      <AppTitle page="Event" isHeading={false} />
      <h1 class="pin-title">{pin.title}</h1>
      <p class="pin-when">{unset ? "Time to pick" : <DayTimeRange from={new Date(pin.start)} to={new Date(pin.end)} />}</p>
      <p class="pin-where">
        <strong>{pin.place ?? pin.where}</strong>
        {pin.where && pin.where !== pin.place && <> · {pin.where}</>}
        {pin.spots !== undefined && <> · <Counted value={pin.spots} one="spot" other="spots" /></>}
      </p>
      {pin.description && <p class="pin-description">{pin.description}</p>}
    </header>

    <Asked pin={pin} />

    <div class="pin-actions">
      {!unset && <a class="button primary" href={urlOf({ kind: "event", id: pin.id })}>Directions</a>}
      {!unset && <Going pin={pin} act={act} isActing={isActing} />}
      <button type="button" class="button" onclick={() => share(pin, location.origin).then(how => notice.value = SHARED[how], (error: Error) => error.name === "AbortError" ? undefined : notice.value = error.message)}>
        Share
      </button>
    </div>

    {!unset && <p class="muted"><a href={urlOf({ kind: "event", id: pin.id })}>Remind me to leave</a></p>}
    {unset && <Times pin={pin} act={act} />}

    <p class="pin-foot muted">
      <Moderate pin={pin} act={act} onGone={() => gone.value = "This event is gone. You deleted it."} onReported={hidden => notice.value = hidden ? "Reported, and hidden." : "Reported."} />
      {" · "}<a href="/">notunh</a> is independent of UNH
    </p>
  </>
}

mount(document.getElementById("app")!, () =>
  <div class="pin-body">
    {() =>
      gone.value    ? <Without>{gone.value}</Without> :
      pin.value     ? <Page pin={pin.value} /> :
      failure.value ? <Without>{failure.value}</Without> :
                      <><Top /><p class="muted">Loading the event…</p></>
    }
    {() => pin.value && !gone.value && notice.value && <p class="notice" role="status">{notice.value}</p>}
  </div>
)
