/** @jsxImportSource bruh/browser */

// Every laundry room, favorites first, with how many washers and dryers are free in each, in columns the eye can
// run down

import { r } from "bruh/reactive"
import { MemoMap } from "bruh/components/misc"
import { KINDS, type Counts, type Kind } from "../infer.mts"
import { ROOMS, pathOf } from "../rooms.mts"
import { seenAt } from "../counts.mts"
import { COUNTS_FRESH_MS, counted, favorites, open, summaryOf } from "../state.mts"
import { now } from "../../shell/lifecycle.mts"
import { ClockTime, Count } from "../../shell/intl.tsx"
import { Next, Star, Usually, plural } from "./common.tsx"

/** "6 of 7" with the free count lit, and under it when none is, when the next should be */
const Cell = ({ kind, counts }: { kind: Kind, counts: Counts | undefined }) =>
  <span class="cell">
    {counts
      ? <>
          <span class="count">
            <strong class={{ live: counts.free > 0 }}><Count value={counts.free} /></strong>
            <span class="muted"> of <Count value={counts.total} /></span>
            <span class="visually-hidden"> {plural(kind)} free</span>
          </span>
          <Next counts={counts} now={now.value} isShort />
        </>
      : <span class="muted" aria-label={`${plural(kind)} not checked yet`}>—</span>
    }
  </span>

const Row = ({ id, name }: { id: string, name: string }) =>
  <li class="room-row">
    <a
      href={pathOf(id)}
      class="room-open"
      onclick={event => {
        event.preventDefault()
        open(id)
      }}
    >
      <span class="room-name">
        <strong>{name}</strong>
        <Usually id={id} />
      </span>
      {() => {
        const summary = summaryOf(id, now.value)
        return KINDS.map(kind => <Cell kind={kind} counts={summary?.[kind]} />)
      }}
    </a>
    <Star id={id} />
  </li>

export const RoomList = () =>
  <>
    <ul class="rooms">
      <li class="rooms-head eyebrow" aria-hidden="true">
        <span>Room</span>
        <span>Washers free</span>
        <span>Dryers free</span>
      </li>
      {/* Each room's row is kept as favorites move it, rather than every row made again */}
      <MemoMap items={r(() => ROOMS.toSorted((a, b) => +favorites.value.has(b.id) - +favorites.value.has(a.id)))}>
        {room => <Row {...room} />}
      </MemoMap>
    </ul>
    <footer class="muted">
      {() => {
        // As fresh as when the rooms were last seen, which a failing ask, or a collector fallen behind, leaves behind
        const value = counted.last.value?.value
        const isFailing = counted.error.value !== undefined
        const at = value ? seenAt(value) : undefined
        const isOld = at !== undefined && (isFailing || now.value - at > COUNTS_FRESH_MS)
        return (
          isOld     ? <>{isFailing ? "Couldn't refresh the counts. " : ""}Showing counts from <ClockTime at={new Date(at)} />. Select a room to see its machines.</> :
          isFailing ? <>Couldn't check the counts just now; trying again. Select a room to see its machines.</> :
                      <>Counts update every few minutes. Select a room to see the latest machine status and remaining times.</>
        )
      }}
    </footer>
  </>
