// What leaves the page with each usage event, decided before posthog-js sends it (usage.tsx gives it beforeSend):
// - Until someone says yes, only page views, page leaves, and errors go, which PostHog counts without storing anything
//   on the device, and each page in them is only the kind of page it is, like /map/place/, never what it's of
// - Every URL is cut to its origin and path, as a query or fragment can hold a search or a place, another site's to its
//   origin alone, and every laundry room's path reads as one, as a room says where someone lives
// - Nothing a page or an element on it says goes, as its title or a link names what's viewed: no title, no element's
//   text or attributes, nothing copied, and no search that led here
// - PostHog's lookup of a place from the IP address is off for every event
// - An unlinked event, like a trip planned, keeps only its own properties, under a random id of its own, with no
//   person, device, session, page, or URL, at the hour, so it can be counted but never tied to anyone or anything else

import type { CaptureResult } from "posthog-js/dist/module.slim.js"

/** What's counted for everyone, without storing anything on the device */
export const COUNTED = new Set(["$pageview", "$pageleave", "$exception"])

/** Events sent unlinked, by name, with the properties each keeps */
export const UNLINKED: Record<string, string[]> = {
  trip_planned: ["from", "to", "hour_of_week", "itineraries", "rides_bus", "walk_only"],
  reminder_set: []
}

const HOUR_MS = 3_600_000

// Properties holding a URL or a path, at any depth, like $current_url, $referrer, $initial_pathname,
// $prev_pageview_pathname, and $session_entry_url, and an error's frames' filename and abs_path, the page's own for a
// script in it
const URL_KEY = /(url|referrer|pathname|filename|abs_path)$/

// Properties holding what a page or an element on it says, or what was searched to reach it: the page's title, a
// clicked element's text and attributes other than its classes, text copied, a link followed off the site, and a search
// engine's query (ph_keyword, also as $initial_ph_keyword and $session_entry_ph_keyword)
const SAYS = /(^|_)title$|^\$el_text$|^\$selected_content$|^\$external_click_url$|^attr__(?!class$)|ph_keyword$/

// A click's elements as posthog-js chains them with nothing but their tags, classes, and places among their siblings,
// like button.primary:attr__class="primary"nth-child="2"nth-of-type="1";div:nth-child="1"nth-of-type="1"
const BARE = String.raw`[a-z][\w-]*(\.[\w-]+)*:(attr__class="[\w -]*")?nth-child="\d+"nth-of-type="\d+"`
const BARE_CHAIN = new RegExp(`^(${BARE}(;${BARE})*)?$`)

const ROOM = /^\/laundry\/.+/i

/** A path as the kind of page it is: /map/place/Kingsbury+Hall as /map/place/, a pin's as /p/, and the map's for no kind as /map/ */
const kindOf = (pathname: string) => {
  const [, kind, what] = pathname.match(/^\/map\/([a-z]*)(.*)/i) ?? []
  if (what === undefined)
    return pathname.replace(/^\/p\/.+/i, "/p/")
  return !what ? pathname : what.startsWith("/") && kind === kind.toLowerCase() ? `/map/${kind}/` : "/map/"
}

/**
 * A URL or path as it may leave: without its query or fragment, another site's as its origin alone, a laundry room's
 * as any room's, and until someone says yes, as the kind of page it is
 */
export const cutUrl = (url: string, isYes: boolean, host?: string) => {
  const at = parsed(url)
  if (at && host !== undefined && at.host !== host)
    return `${at.protocol}//${at.host}`
  const pathname = (at?.pathname ?? url.split(/[?#]/)[0]).replace(ROOM, "/laundry/room/")
  return (at ? `${at.protocol}//${at.host}` : "") + (isYes ? pathname : kindOf(pathname))
}

// URL.canParse is newer than Safari 16.4
const parsed = (url: unknown) => {
  try {
    return typeof url === "string" ? new URL(url) : undefined
  }
  catch {}
}

/** Properties as they may leave, at any depth: what pages say left out, URLs cut, and a click's elements bare or gone */
const cut = <T extends object>(properties: T | undefined, cutOne: (url: string) => string): T | undefined =>
  properties && Object.fromEntries(Object.entries(properties).flatMap(([key, value]) => {
    if (SAYS.test(key) || key === "$elements_chain" && !(typeof value === "string" && BARE_CHAIN.test(value)))
      return []
    return [[key, cutValue(key, value, cutOne)]]
  })) as T

const cutValue = (key: string, value: unknown, cutOne: (url: string) => string): unknown =>
  typeof value === "string"                          ? URL_KEY.test(key) ? cutOne(value) : value :
  Array.isArray(value)                               ? value.map(item => cutValue(key, item, cutOne)) :
  value instanceof Date || typeof value !== "object" ? value :
                                                       value && cut(value, cutOne)

/** An event as it may leave, given whether its browser said yes; null for one that mustn't */
export const beforeSend = (isYes: () => boolean) => (event: CaptureResult | null): CaptureResult | null => {
  const isYesNow = isYes()
  if (!event || !isYesNow && !COUNTED.has(event.event))
    return null
  const kept = UNLINKED[event.event]
  if (kept) {
    const at = event.timestamp?.getTime() ?? Date.now()
    return {
      uuid:       crypto.randomUUID(),
      event:      event.event,
      timestamp:  new Date(at - at % HOUR_MS),
      properties: {
        ...Object.fromEntries(kept.filter(key => key in event.properties).map(key => [key, event.properties[key]])),
        // The project's key, without which PostHog takes nothing
        token:                   event.properties.token,
        distinct_id:             crypto.randomUUID(),
        $process_person_profile: false,
        $geoip_disable:          true
      }
    }
  }
  // The site's own host, against which a URL is another site's
  const host = typeof event.properties.$host === "string" ? event.properties.$host : parsed(event.properties.$current_url)?.host
  const cutOne = (url: string) => cutUrl(url, isYesNow, host)
  return {
    ...event,
    properties: { ...cut(event.properties, cutOne), $geoip_disable: true },
    $set:       cut(event.$set, cutOne),
    $set_once:  cut(event.$set_once, cutOne)
  }
}
