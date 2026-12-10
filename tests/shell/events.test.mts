import { test, expect } from "vitest"
import fc from "fast-check"
import type { CaptureResult } from "posthog-js/dist/module.slim.js"
import { COUNTED, UNLINKED, beforeSend, cutUrl } from "../../src/shell/events.mts"

const TOKEN = "phc_key"
const AT = new Date("2026-10-20T14:37:12.345Z")

/** Whatever else posthog-js may put on an event, under any name, its own like $session_id among them */
const extra = fc.dictionary(
  fc.oneof(fc.string(), fc.constantFrom("distinct_id", "$device_id", "$session_id", "$window_id", "$user_id", "$pageview_id", "$prev_pageview_pathname", "$referrer", "$initial_referrer", "$referring_domain", "$current_url", "$pathname", "$host", "$set", "$set_once", "$ip", "$lib")),
  fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.object())
)

const trip = { from: "Holloway Commons", to: "elsewhere", hour_of_week: 38, itineraries: 2, rides_bus: true, walk_only: false }

const event = (name: string, properties: Record<string, unknown>, more: Partial<CaptureResult> = {}): CaptureResult =>
  ({ uuid: "0192f2a4-0000-7000-8000-000000000000", event: name, properties: { ...properties, token: TOKEN }, timestamp: AT, ...more })

test("a trip planned keeps its ends, its hour, and its plan, under ids of its own at the hour, and nothing else of the event", () =>
  fc.assert(fc.property(extra, extra, extra, (properties, $set, $set_once) => {
    const sent = beforeSend(() => true)(event("trip_planned", { ...properties, ...trip }, { $set, $set_once }))!
    const { token, distinct_id, $process_person_profile, $geoip_disable, ...kept } = sent.properties
    expect(kept).toEqual(trip)
    expect(token).toBe(TOKEN)
    expect($process_person_profile).toBe(false)
    expect($geoip_disable).toBe(true)
    expect(distinct_id).not.toBe(properties.distinct_id)
    expect(sent.uuid).not.toBe("0192f2a4-0000-7000-8000-000000000000")
    expect(Object.keys(sent).sort()).toEqual(["event", "properties", "timestamp", "uuid"])
    expect(sent.timestamp).toEqual(new Date("2026-10-20T14:00:00.000Z"))
  }))
)

test("two trips planned on one device share no id", () => {
  const send = beforeSend(() => true)
  const [a, b] = [send(event("trip_planned", trip))!, send(event("trip_planned", trip))!]
  expect(a.uuid).not.toBe(b.uuid)
  expect(a.properties.distinct_id).not.toBe(b.properties.distinct_id)
})

test("until someone says yes only page views, page leaves, and errors go, and every event skips the lookup of a place by IP", () =>
  fc.assert(fc.property(fc.constantFrom(...COUNTED, "$autocapture", "$rageclick", "$web_vitals", "$opt_in", "trip_planned", "dining_searched"), fc.boolean(), (name, isYes) => {
    const sent = beforeSend(() => isYes)(event(name, {}))
    expect(sent === null).toBe(!isYes && !COUNTED.has(name))
    if (sent && !(name in UNLINKED))
      expect(sent.properties.$geoip_disable).toBe(true)
  }))
)

test("every URL goes without its query or fragment, another site's as its origin, and a laundry room's as any room's", () => {
  const sent = beforeSend(() => true)(event("$pageview", {
    $current_url:      "https://notunh.app/laundry/adams-tower/?from=home#machines",
    $host:             "notunh.app",
    $pathname:         "/laundry/adams-tower/",
    $referrer:         "https://notunh.app/map/?to=laundry/stoke-hall-g05",
    $referring_domain: "notunh.app",
    $initial_referrer: "$direct"
  }, { $set_once: { $initial_current_url: "https://notunh.app/dining/?q=tofu", $initial_referrer: "https://www.reddit.com/r/unh/comments/abc/tofu/" } }))!
  expect(sent.properties).toMatchObject({
    $current_url:      "https://notunh.app/laundry/room/",
    $pathname:         "/laundry/room/",
    $referrer:         "https://notunh.app/map/",
    $referring_domain: "notunh.app",
    $initial_referrer: "$direct"
  })
  expect(sent.$set_once).toEqual({ $initial_current_url: "https://notunh.app/dining/", $initial_referrer: "https://www.reddit.com" })
  expect(cutUrl("/laundry/", false)).toBe("/laundry/")
  expect(cutUrl("/laundry/adams-tower", true)).toBe("/laundry/room/")
})

test("until someone says yes, each page is the kind of page it is, and a page of no kind is the map's", () => {
  expect(cutUrl("/map/place/Kingsbury+Hall", false)).toBe("/map/place/")
  expect(cutUrl("/map/section/202610/12009", false)).toBe("/map/section/")
  expect(cutUrl("/map/you", false)).toBe("/map/you")
  expect(cutUrl("/map/parking", false)).toBe("/map/parking")
  expect(cutUrl("/map/", false)).toBe("/map/")
  expect(cutUrl("/map/Kingsbury+Hall", false)).toBe("/map/")
  expect(cutUrl("/MAP/Kingsbury/Hall", false)).toBe("/map/")
  expect(cutUrl("/p/abc123", false)).toBe("/p/")
  expect(cutUrl("https://notunh.app/laundry/adams-tower/", false)).toBe("https://notunh.app/laundry/room/")
  expect(cutUrl("/dining/", false)).toBe("/dining/")
  expect(cutUrl("/", false)).toBe("/")
  // And for yes, the page itself, which the usage text says is counted
  expect(cutUrl("/map/place/Kingsbury+Hall", true)).toBe("/map/place/Kingsbury+Hall")
})

/** A name as a page holds one, in words no property of posthog-js' own has */
const name = fc.array(fc.stringMatching(/^Q[a-z]{2,8}$/), { minLength: 1, maxLength: 3 }).map(words => words.join(" "))

/** A page of the site that names what it shows, with that name as the page's title and link say it */
const page = fc.oneof(
  name.map(name => ({ name, path: `/laundry/${name.toLowerCase().replaceAll(" ", "-")}/`, title: `${name} · Laundry · notunh`, isRoom: true })),
  fc.tuple(fc.constantFrom("place", "section", "activity", "person", "course", "room", "event", "stop", "bus", "parking", "area", "program", "new", "edit"), name)
    .map(([kind, name]) => ({ name, path: `/map/${kind}/${name.replaceAll(" ", "+")}`, title: `${name} · notunh`, isRoom: false })),
  name.map(name => ({ name, path: `/p/${name.replaceAll(" ", "")}`, title: `${name} · notunh`, isRoom: false }))
)

/** Everything of a page that posthog-js may put on an event, wherever it puts it, for a page view, a leave, an error, or a click */
const said = ({ name, path, title }: { name: string, path: string, title: string }, query: string) => {
  const url = `https://notunh.app${path}${query}`
  return {
    properties: {
      $current_url:            url,
      $host:                   "notunh.app",
      $pathname:               path,
      $referrer:               url,
      $prev_pageview_pathname: path,
      $session_entry_url:      url,
      $session_entry_pathname: path,
      $session_entry_ph_keyword: name,
      ph_keyword:              name,
      title,
      $el_text:                name,
      $selected_content:       name,
      $external_click_url:     `https://www.google.com/maps/place/${name}`,
      $elements:               [{ tag_name: "a", $el_text: name, attr__href: path, "attr__aria-label": name, nth_child: 1, nth_of_type: 1 }],
      $elements_chain:         `a:attr__href="${path}"href="${path}"nth-child="1"nth-of-type="1"text="${name}"`,
      $exception_list:         [{ type: "error", value: "oops", stacktrace: { frames: [{ filename: url, abs_path: url, lineno: 1 }] } }]
    },
    $set:      { $current_url: url, $pathname: path },
    $set_once: { $initial_current_url: url, $initial_pathname: path, $initial_referrer: url, $initial_ph_keyword: name, $initial_title: title }
  }
}

/** What an event says outside its own URLs, which for yes may name the page viewed */
const besidesUrls = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(besidesUrls) :
  value && typeof value === "object" && !(value instanceof Date)
    ? Object.fromEntries(Object.entries(value).filter(([key]) => !/(url|referrer|pathname|filename|abs_path)$/.test(key)).map(([key, value]) => [key, besidesUrls(value)]))
    : value

test("[SHELL-02] no property of a page view, leave, error, or click names a laundry room, its title included, whatever the answer", () =>
  fc.assert(fc.property(page.filter(page => page.isRoom), fc.constantFrom(...COUNTED, "$autocapture", "$rageclick"), fc.constantFrom("", "?from=home", "#machines"), fc.boolean(), (room, name, query, isYes) => {
    const { properties, ...more } = said(room, query)
    const sent = beforeSend(() => isYes)(event(name, properties, more))
    expect(JSON.stringify(sent)).not.toMatch(new RegExp(`${room.name}|${room.path}`, "i"))
    if (sent)
      expect(sent.properties.$pathname).toBe("/laundry/room/")
  }))
)

test("[SHELL-03] until someone says yes, a page view, leave, or error says the kind of page viewed and never what it's of", () =>
  fc.assert(fc.property(page, fc.constantFrom(...COUNTED), fc.constantFrom("", "?from=search", "#top"), (viewed, name, query) => {
    const { properties, ...more } = said(viewed, query)
    const sent = beforeSend(() => false)(event(name, properties, more))!
    const words = viewed.name.split(" ")
    for (const word of words)
      expect(JSON.stringify(sent)).not.toMatch(new RegExp(word, "i"))
    expect(sent.properties.$pathname).toMatch(/^\/(map\/[a-z]+|laundry\/room|p)\/$/)
  }))
)

test("for yes, a page names what it shows only in its own URLs, never in a title, an element's text or link, or a search", () =>
  fc.assert(fc.property(page, fc.constantFrom(...COUNTED, "$autocapture"), (viewed, name) => {
    const { properties, ...more } = said(viewed, "")
    const sent = beforeSend(() => true)(event(name, properties, more))!
    for (const word of viewed.name.split(" "))
      expect(JSON.stringify(besidesUrls(sent))).not.toMatch(new RegExp(word, "i"))
    expect(sent.properties.$elements).toEqual([{ tag_name: "a", nth_child: 1, nth_of_type: 1 }])
  }))
)

test("a click's elements keep their tags, classes, and places as posthog-js chains them bare", () => {
  const chain = `button.primary:attr__class="primary"nth-child="2"nth-of-type="1";div:nth-child="1"nth-of-type="1"`
  expect(beforeSend(() => true)(event("$autocapture", { $elements_chain: chain }))!.properties.$elements_chain).toBe(chain)
})
