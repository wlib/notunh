/** @jsxImportSource bruh/browser */

// Whether a hall is open now, and its hours on the day being looked at

import { index, hall, day, now, hallStatus, hallName } from "../state.mts"
import type { Span } from "../menus.mts"
import { MINUTES_A_DAY, menuDays, spansOn, wallDate } from "../hours.mts"
import type { Day as CalendarDay } from "../../shared/time.mts"
import { segmentOf, slug } from "../../shared/slug.mts"
import { ClockRange } from "../../shell/intl.tsx"
import { Opens, WallClock } from "./common.tsx"

const HOURS_PAGE = "https://www.unh.edu/dining/about/hours-operation"

/** Lit when the hall is open now, and not there at all where its hours now aren't known */
export const OpenDot = ({ id }: { id: string }) =>
  () => {
    const status = hallStatus.value[id]
    return status &&
      <span
        class="open-dot"
        data-open={status.isOpen ? "true" : "false"}
        role="img"
        aria-label={status.isOpen ? "Open now" : "Closed now"}
      />
  }

/** Like "7:15 AM – 9:00 PM", with a range running past midnight as two times, since together they'd get dates */
const Range = ({ day, span: [open, close] }: { day: CalendarDay, span: Span }) =>
  close > MINUTES_A_DAY
    ? <><WallClock at={{ day, minute: open }} /> – <WallClock at={{ day, minute: close }} /></>
    : <ClockRange from={wallDate({ day, minute: open })} to={wallDate({ day, minute: close })} timeZone="UTC" />

export const HallHours = () =>
  () => {
    const hours = index.value.hours[hall.value]
    if (!hours)
      return null

    const special = hours.special?.[day.value]
    const spans = spansOn(hours, day.value, menuDays(index.value, hall.value))
    const status = hallStatus.value[hall.value]
    // How the hall stands now says the most of today, and of the day it next opens, which is shown once it's closed
    const isNow = day.value === now.value.day || (status?.isOpen === false && status.opens?.day === day.value)

    return (
      <p class="hall-hours">
        <span>
          {isNow && status
            ? status.isOpen
              ? <><strong class="live">Open</strong> until <WallClock at={status.closes} /></>
              : <><strong>Closed</strong>{status.opens && <> · opens <Opens at={status.opens} from={now.value.day} /></>}</>
            : !spans
              ? <>No menu posted; hours may differ</>
              : spans.length
                ? <>Hours {spans.map((span, i) => <>{i > 0 && ", "}<Range day={day.value} span={span} /></>)}</>
                : <strong>Closed all day</strong>
          }
          {special && <span class="muted"> · {special.note}</span>}
        </span>
        <span class="links">
          <a href={HOURS_PAGE} target="_blank" rel="noopener">Hours vary on breaks</a>
          <a href={`/map/place/${segmentOf(hallName(hall.value))}`}>On the map</a>
          <a href={`/map/?to=dining/${slug(hallName(hall.value))}`}>Directions</a>
        </span>
      </p>
    )
  }
