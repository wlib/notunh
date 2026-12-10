/** @jsxImportSource bruh/browser */

// The ways to get there by bus, and walking the whole way, with UNH Police's walking escort where no bus goes on
// campus, and for a visit, where to park for it instead

import { r } from "bruh/reactive"
import { lateness, slack } from "../../transit/models/forecast.mts"
import { type Itinerary, type Leg, type RideLeg, wayKey } from "../../routing/plan.mts"
import { ClockRange, Counted, Distance, List, Minutes, clockText } from "../../shell/intl.tsx"
import { Icon } from "../../shell/ui.tsx"
import { NoBuses, RouteBadge, StopLink, Time, TimesFrom, minutes, nowMs, route } from "./common.tsx"
import { state } from "../state/map.mts"
import { capture } from "../../shell/usage.tsx"
import { RemindTrip } from "./Remind.tsx"
import { lastHeadsUp } from "../../reminders/ui/Sheet.tsx"
import { isTooSoon } from "../../reminders/reminder.mts"
import { parkingFor } from "./Parking.tsx"
import { DayName, LinkLine, share } from "./Pages.tsx"
import { Escort } from "./Phones.tsx"
import { othersOf } from "../state/ways.mts"
import { localDay } from "../../shared/time.mts"

/** Minutes between two times as displayed, so durations agree with the clock times beside them */
const minutesBetween = (start: number, end: number) =>
  Math.max(1, Math.floor(end / 60) - Math.floor(start / 60))

/** Epoch seconds as a time, and as the day too where it isn't today: "Tomorrow 8:00 AM" */
const DayTime = ({ seconds }: { seconds: number }) => {
  const day = localDay(seconds * 1000)
  return day === localDay(nowMs()) ? <Time seconds={seconds} /> : <><DayName day={day} /> <Time seconds={seconds} /></>
}

/** Legs worth mentioning, skipping walks across the street */
const shownLegs = (itinerary: Itinerary) =>
  itinerary.legs.filter(leg => leg.kind === "ride" || leg.meters > 30)

const LegChip = ({ leg }: { leg: Leg }) =>
  leg.kind === "walk"
    ? <span class="walk-chip"><Icon name="walk" /><Minutes value={minutes(leg.end - leg.start)} /></span>
    : <RouteBadge route={route(leg.run.trip.route)} />

const Delay = ({ seconds }: { seconds: number }) => {
  const late = Math.round(seconds / 60)
  return (
    late > 0 ? <><Minutes value={late} /> late</> :
    late < 0 ? <><Minutes value={-late} /> early</> :
               "on time"
  )
}

/**
 * What to know about a boarding: that the bus waits there a minute or more, as for its scheduled time, when to be at
 * the stop for the first ride, or how long there is to change buses
 */
const Boarding = ({ itinerary, leg }: { itinerary: Itinerary, leg: RideLeg }) => {
  const { run, fromPosition, start } = leg
  if (run.departures[fromPosition] - run.arrivals[fromPosition] >= 60)
    return <>Waits here until <Time seconds={start} /></>
  const previous = itinerary.legs.slice(0, itinerary.legs.indexOf(leg)).findLast(leg => leg.kind === "ride")
  return previous
    ? <><Minutes value={minutes(start - previous.end)} /> to change</>
    : <>Be there by <Time seconds={start - slack(run, fromPosition, start, state.now.peek())} /></>
}

const Steps = ({ itinerary }: { itinerary: Itinerary }) =>
  <ol class="steps">
    {shownLegs(itinerary).map(leg => {
      if (leg.kind === "walk")
        return (
          <li class="step">
            <Icon name="walk" />
            <span>
              Walk <Minutes value={minutes(leg.end - leg.start)} /> (<Distance meters={leg.meters} />) to {leg.to.name}
            </span>
          </li>
        )

      const { run, fromPosition, toPosition } = leg
      const stops = toPosition - fromPosition
      return (
        <li class="step ride" style={`--route-color: ${route(run.trip.route).color}`}>
          <RouteBadge route={route(run.trip.route)} />
          <div>
            <div>
              <strong><Time seconds={leg.start} /></strong> Board at <StopLink stop={run.trip.stops[fromPosition]} />
            </div>
            <div class="muted">
              Toward {run.trip.headsign} · <Counted value={stops} one="stop" other="stops" /> ·{" "}
              {run.isLive
                ? <span class="live">Live, <Delay seconds={lateness(run, fromPosition)} /></span>
                : "Scheduled"}
              {" · "}<Boarding itinerary={itinerary} leg={leg} />
            </div>
            <div>
              <strong><Time seconds={leg.end} /></strong> Get off at <StopLink stop={run.trip.stops[toPosition]} />
            </div>
          </div>
        </li>
      )
    })}
  </ol>

/**
 * When to leave: how soon, now once it's too soon to remind of (isTooSoon), as the card is then the reminder, or with
 * a time to get there by or leave at, when, and when it gets there, each with its day where that isn't today
 */
const Leave = ({ itinerary: { start, end } }: { itinerary: Itinerary }) =>
  () => {
    const wait = start - state.now.value
    return (
      state.by.value !== undefined || state.at.value !== undefined ? <>Leave at <DayTime seconds={start} /> · arrives <DayTime seconds={end} /></> :
      isTooSoon({ start, headsUp: lastHeadsUp.value }, state.now.value) ? "Leave now" :
      wait < 3600                  ? <>Leave in <Minutes value={minutes(wait)} /></> :
                                     <>Leave at <Time seconds={start} /></>
    )
  }

/** The times and legs of a departure, and when to leave for it */
const Summary = ({ itinerary: it }: { itinerary: Itinerary }) =>
  <>
    <span class="itinerary-times">
      <strong><ClockRange from={new Date(it.start * 1000)} to={new Date(it.end * 1000)} /></strong>
      <span class="duration"><Minutes value={minutesBetween(it.start, it.end)} /></span>
    </span>
    <span class="itinerary-legs">
      {shownLegs(it).map(leg => <LegChip leg={leg} />)}
      <span class="leave"><Leave itinerary={it} /></span>
    </span>
  </>

/** Chooses a departure, by the way it goes rather than by object, as a replan's fresher copy of it is still the one chosen */
const choose = (it: Itinerary) => {
  state.choose(wayKey(it))
  capture("itinerary_chosen", { rides: it.legs.filter(leg => leg.kind === "ride").length })
}

/**
 * A way there, at its best departure, or the one of its departures chosen, and its other departures in a line under
 * it, each a tap from being the one chosen, its steps and reminder with it
 */
const WayCard = ({ departures }: { departures: Itinerary[] }) => {
  const keys = departures.map(wayKey)
  const chosen = r(() => {
    const current = state.itinerary.value
    return current && departures[keys.indexOf(wayKey(current))]
  })
  const isSelected = r(() => chosen.value !== undefined)
  const shown = r(() => chosen.value ?? departures[0])

  const summary: HTMLButtonElement =
    <button
      type="button"
      class="itinerary-summary"
      aria-expanded={r(() => isSelected.value ? "true" : "false")}
      onclick={() => choose(shown.peek())}
    >
      {() => <Summary itinerary={shown.value} />}
    </button>

  return (
    <li class={{ itinerary: true, selected: isSelected }}>
      {summary}
      {departures.length > 1 &&
        <div class="also" role="group" aria-label="Other departures">
          Also{" "}
          {() => <List type="unit" items={othersOf(departures, shown.value).map(other =>
            <button
              type="button"
              class="also-time"
              // An accessible name is text, never elements, so its time is formatted here
              aria-label={`Leave at ${clockText(other.start * 1000)}`}
              onclick={() => {
                choose(other)
                // The button tapped is now the card's own departure, so focus goes there
                summary.focus()
              }}
            >
              <Time seconds={other.start} />
            </button>
          )} />}
        </div>
      }
      {() => isSelected.value && <Steps itinerary={shown.value} />}
      {() => isSelected.value && <div class="remind"><RemindTrip itinerary={shown.value} /></div>}
    </li>
  )
}

/** Whether the itinerary drawn is walking the whole way, chosen or leading */
const isWalkDrawn = r(() => state.itinerary.value?.legs.every(leg => leg.kind === "walk") === true)

/**
 * Walking the whole way, and once it's the way drawn, a reminder for it: leaving now, or so as to be there by the
 * time asked. Before the buses where it feels better than the best of them, and then the way drawn unless another's
 * chosen, else after them, "Or walk"
 */
const WalkOption = ({ first }: { first: boolean }) =>
  () => {
    const option = state.walk.value
    const isSelected = isWalkDrawn
    return option && option.isFirst === first &&
      <>
        <button
          type="button"
          class={{ "walk-option": true, selected: isSelected }}
          aria-pressed={r(() => isSelected.value ? "true" : "false")}
          onclick={() => {
            state.choose("walk")
            capture("itinerary_chosen", { rides: 0 })
          }}
        >
          <Icon name="walk" />
          {first ? "Walk" : "Or walk"} <Minutes value={option.minutes} /> · <Distance meters={option.meters} />
          {() => state.by.value !== undefined && state.itinerary.value && isSelected.value && <> · leave <Time seconds={state.itinerary.value.start} /></>}
        </button>
        {() => isSelected.value && <div class="remind"><RemindTrip itinerary={state.itinerary.value!} /></div>}
      </>
  }

/** A departure's first bus, by its route, where it leaves from, and when, with its day where that isn't today */
const FirstRide = ({ itinerary }: { itinerary: Itinerary }) => {
  const ride = itinerary.legs.find(leg => leg.kind === "ride")!
  return <><RouteBadge route={route(ride.run.trip.route)} /> leaves {state.feed.peek().stops[ride.run.trip.stops[ride.fromPosition]].name} at <DayTime seconds={ride.start} /></>
}

/**
 * That the way chosen can no longer be caught, rather than another drawn in its place unsaid: its bus gone, and the
 * way's next departure chosen instead, or none
 */
const Lost = () =>
  () => {
    const lost = state.lost.value
    const ride = lost?.was?.legs.find(leg => leg.kind === "ride")
    const gone = ride ? <>The <Time seconds={ride.start} /> <RouteBadge route={route(ride.run.trip.route)} /> you chose can't be caught now</> : "The way you chose can't be caught now"
    return lost &&
      <p class="notice" role="status">
        {gone}{lost.next ? <> · its next is chosen, at <DayTime seconds={lost.next.start} /></> : " · choose another"}
      </p>
  }

/**
 * Where no way by bus is listed: nothing while walking's quicker and buses run, else that none gets there soon, and
 * when the first does, however far ahead, or that none does through tomorrow
 */
const NoBus = () =>
  () => {
    const next = state.nextBus.value
    return (
      next?.isSoon && state.walk.value ? undefined :
      next?.isSoon || !next ? <NoBuses>No bus gets there {next ? "in the next few hours" : "through tomorrow"}.</NoBuses> :
                              <NoBuses>No bus gets there in the next few hours. The first, <FirstRide itinerary={next.first} />.</NoBuses>
    )
  }

/** Directions' link, to the place and by the time asked, from wherever it's opened */
const Share = () =>
  () => {
    const page = state.tripPage.value
    return page && <button type="button" class="button" onclick={() => share(`Directions to ${state.to.peek()!.name}`, page)}>Share</button>
  }

export const Itineraries = () =>
  <section class="itineraries" aria-live="polite">
    <Lost />
    {() => !state.makesIt.value && state.itineraries.value.length > 0 &&
      <p class="muted notice">Nothing gets there by <DayTime seconds={state.by.value!} /> · soonest first</p>
    }
    <WalkOption first={true} />
    {() =>
      state.ways.value.length
        ? <ul>
            {state.ways.value.map(departures => <WayCard departures={departures} />)}
          </ul>
        : <NoBus />
    }
    <TimesFrom />
    <Escort />
    <WalkOption first={false} />
    {() => state.visiting.value && <div class="lines"><LinkLine to={parkingFor(state.visiting.value)}>Parking</LinkLine></div>}
    <Share />
  </section>
