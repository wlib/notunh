# Testing

Three suites, each run by its own command, none of which asks anything of any upstream source.

```sh
npm test                    # vitest: the property tests, the Worker's, and the ledger's check
npm run test:browser        # Playwright, Chromium and WebKit: the harness, each feature, and the flows, but @slow
npm run test:browser:grids  # the grids alone, but @slow
npm run test:browser:full   # everything: the flows, the grids, and the tests tagged @slow
npm run test:ios            # Mobile Safari in a booted iOS Simulator, through safaridriver; skipped where there's none
npm run typecheck
```

The browser tests build the site once into a temporary folder (`tests/browser/setup.mts`); `NOTUNH_DIST` names a build to reuse, or a folder to build into once and keep. Once: `npx playwright install chromium webkit`. One run at a time, with two workers, as each is a browser drawing a map; on a machine short of memory, one engine at a time (`--project=chromium`, then `--project=webkit`). `NOTUNH_SHOTS` names a folder for the screenshots the specs take. A grid's file named alone runs only with `NOTUNH_GRIDS=1` (or `NOTUNH_FULL=1`), as the default run leaves `tests/browser/grids/` out.

## How it's organized

- **Property tests** (`tests/<domain>/*.test.mts`, vitest and fast-check) mirror `src/`: a module's rules, stated for every input, with no DOM. `tests/worker/` has the Worker's, on an in-memory D1.
- **Browser unit tests** (`tests/browser/*.browser.mts`) are one feature each in a real browser, against the built site served by `tests/browser/fixture.mts`: the service worker's releases, the sheet, search, a page.
- **End-to-end flows** follow a person through several features, against the Worker's app too (`test.use({ hasWorker: true })`).
- **Grids** run one check over every kind of thing, or every state of one, made from the build's own data (`tests/browser/support/data.mts`), so a kind added to the data is tested the day it's added.

```
tests/
  <domain>/*.test.mts          property tests, mirroring src/; tests/worker/ the Worker's, on an in-memory D1
  known.test.mts               the ledger's convention; known-bugs.json is the ledger's ids
  browser/
    *.browser.mts              one feature each (older; they assume the fixtures' data)
    support/                   the harness: contexts, page objects, camera, the build's data; harness.browser.mts
    flows/<group>.browser.mts  a person through several features, a file per ledger group, its helpers beside it in
                               <group>.support.mts: a11y, bus, cal, cam, crs, dine, home, laun, load, map, park, pin,
                               pin-form, pin-page, rem, render (the errors production reports), shell, shell-time,
                               srch, sw, sync, trip
    grids/<check>.browser.mts  one check over every kind or state: a11y (landmarks, headings, targets, names, large
                               text), budgets (bytes and requests per load), camera (framing at each detent and
                               viewport), degraded (every page against every way its data fails), directions (search
                               to a way there for every kind), entry (every way into a page, and Back), moments (the
                               pages that tell time at each moment of a day and a term), offline, sync (every kind
                               kept for you, two tabs, two devices, one offline), things (every kind's page by its link)
  ios/                         Mobile Safari in the iOS Simulator: harness.ios.mts, safari.ios.mts
```

By tier, per engine (December 2026, a build of real data with tiles): `npm test` runs about 1,290 tests, 95 of them known bugs, in under a minute; `test:browser` 438, about half known bugs, in 14 to 16 minutes with two workers; `test:browser:grids` 286, about 75 known bugs, in 7 to 15; and `test:browser:full` 847. A build from the fixtures skips what needs tiles, so runs fewer and sooner.

A test's title is a sentence saying what's true, as a person would see it. A slow one, over a minute or so, ends its title with `@slow`.

## The harness

Everything a new spec needs is in `tests/browser/support/`, each file's header saying what it's for:

- `contexts.mts`: `test` and `expect`, in place of Playwright's own; the `phone` and `desktop` presets for `test.use`, each cut off from the internet, on Durham's clock, standing at Thompson Hall; the fixtures `fixture` (the site's server), `worker` (the Worker's app, with `hasWorker`), `persistentContext`, and `anotherContext` (a second device); and `routed`, `hide`, `show`, `skewClock`, `moveClock`, and `setOffline`.
- `app.mts`: the flows as page objects, by role and label: `sheet`, `search`, `thing`, `directions`, `you`.
- `camera.mts`: where something is on the map against the part of it in sight: `mapReady`, `settled`, `measure`, `expectFramed`. The panel is found by `sheetOf`, and nowhere else.
- `data.mts`: the build's data, `things` and `grid`, and its data as of now, `shifted…` and `route…`.
- `harness.browser.mts`: the harness's own tests, and the shortest example of each of the above.

```ts
// tests/browser/grids/framed.browser.mts
import { open } from "../fixture.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { sheet } from "../support/app.mts"
import { expectFramed, mapReady } from "../support/camera.mts"
import { grid, hasTiles } from "../support/data.mts"

test.use(phone)

for (const { kind, name, path, isOdd } of grid.filter(thing => thing.at))
  test(`${isOdd ? "an odd" : "an ordinary"} ${kind} opens at half, framed`, async ({ page, fixture }) => {
    test.skip(!hasTiles, "the build has no map tiles")
    await open(page, fixture.origin, path)
    await mapReady(page)
    await expect(sheet(page).heading).toContainText(name)
    await expectFramed(page, "focus")
  })
```

The site's server (`fixture.mts`) publishes releases of the dining page (`publish`) and of the map's (`publishMap`), goes offline (`setOffline`), answers a path with an error (`setStatus`, `clearStatus`), a captive portal's page (`setPortal`), or other JSON (`setJson`), sends data late (`setDelay`) or holds it until released (`setStall`), and keeps what was asked for (`requests`) and which proxied requests were cancelled (`cancelled`). With no Worker behind it, it answers the API with 503, but for the pins (`/api/pinsFrom`), which it answers as none, so no home says students' events couldn't load a few seconds into a spec that isn't about them. The Worker's app in Node (`tests/worker/serve.mts`, by `startWorker`) keeps its mail (`GET /__mail`), moves its clock (`POST /__clock?by=<ms>`), and asks nothing outside this machine: `tests/worker/guard.mts` refuses it, and `worker.refused` says what.

`tests/ios/` is apart from the rest: `safari.mts` drives the real Mobile Safari by a few WebDriver commands, for what Playwright's WebKit, a desktop build, can't show: the back-forward cache, storage that isn't kept between loads without a service worker (BRUH-01), and the system's Text Size (A11Y-01, set by `xcrun simctl ui <udid> content_size`). Once: `safaridriver --enable`. safaridriver boots the simulator it drives (here an iPhone 16e on iOS 18.6), which can take a minute on a session's first start; boot one first (`xcrun simctl boot <udid>`) so `npm run test:ios` finds one, keep only one booted, as each costs gigabytes, and shut it down after (`xcrun simctl shutdown all`). Only one WebDriver session can drive Safari at a time, so a `safaridriver` left running with a session open makes every test skip. Every test there is skipped, saying why, where none of that is to be had.

## Known bugs fail on purpose

A bug that's known and not yet fixed is a test of the right behavior, marked as failing, and titled with its id from the ledger, `tests/known-bugs.json` (id to `{ title, severity, group, layer, engines, fixed? }`). Fixing the bug turns the test red, as passing unexpectedly, and the fix removes the mark and gives the ledger's entry its `fixed`, the wave that fixed it: the entry stays, so the test keeps its id in its title and guards the fix from then on, and may never be marked failing again.

```ts
// vitest
test.fails("[CAM-01] a place opened at half is framed above the sheet", () => { … })

// Playwright: marked just before the assertion that states the bug, so a failure on the way there is a real one
test("[CAM-01] a place opened at half is framed above the sheet", async ({ page }) => {
  await open(page, fixture.origin, place.path)
  await expect(sheet(page).heading).toHaveText(place.name)
  test.fail()
  await expectFramed(page, "focus")
})

// Playwright, where one engine alone has the bug
test("a place opened at half is framed above the sheet", async ({ page, browserName }) => {
  test.fail(browserName === "webkit", "CAM-01")
  …
})
```

A grid's rows carry their ids as data, and its title brackets the row's, so the id is in the title as it runs:

```ts
for (const [typed, group, known] of [["parking", "Parking", "SRCH-02"], ["scores", "Sports"]] as const)
  test(`${known ? `[${known}] ` : ""}"${typed}" leads with ${group}`, async ({ page }) => {
    test.fail(known !== undefined, known)
    …
  })
```

A guard, behavior that works and is worth keeping (the ledger's `G-nn`), is cited the same way, `[G-16] …`, and passes; it's never a reason to mark a test failing.

`tests/known.test.mts` holds the convention: every id a title cites, or a grid's row gives, is in the ledger or is a guard's, and every `test.fails(`, `test.fail(`, and `it.fails(` sits in or under a title that cites a bug's id, brackets a row's, or gives one as its reason. Every known bug a test cites is marked failing somewhere, so taking a mark off while the bug's in the ledger fails too, but those `PASSING` names there with why: CAM-11, a production error the suite hasn't reproduced, whose tests guard what was tried. Ids no test cites yet are a note, which `npx vitest run tests/known.test.mts` shows.

Some of the marks that are left still sit at the top of their tests, from before the rule above: a failure on the way to the bug's assertion counts as the bug's there. A test touched for any reason moves its mark down. The harness's own checks as a test ends, a route that never fired and a throwaway WebKit context that lost what was kept, fail a test whatever its mark.

The ledger (`tests/known-bugs.json`, from the QA of December 2026) holds 231 known bugs, 226 of them fixed since and guarded by the tests that caught them, and the suite tests 229 of them: CAM 12, TRIP 18, BUS 12, SRCH 13, MAP 21, HOME 17, SHELL 10, SW 5, LOAD 9, SYNC 12, PIN 27, CRS 18, DINE 12, LAUN 9, PARK 8, REM 6, CAL 4, A11Y 8, SRV 5, and BRUH 1. The two without a test are said in the ledger: BUS-09 is UNH's feed data, and SW-01 didn't reproduce, so the offline grid's rows guard it instead. SRV-05, Cloudflare's own redirect, is tested only as the address the map asks for, as the local site's server doesn't redirect. Still open: BUS-09, CAM-11, LOAD-07, MAP-20 (a rename of a place whose name is a key of rooms, events, and links), and SHELL-10's second half (PostHog starting whatever the usage answer, which waits on its owner). CAM-11, a production error seen nowhere here, is tested by guards that pass.

## Adding to it

- **A kind of thing**: add it to `things` in `support/data.mts`, found by what it is in the build's data, never by a name, with its page's path from `urlOf` (`src/map/link.mts`). Every grid over `grid` then has two more rows, an ordinary one and an odd one. Where the fixtures (`tests/fixtures/data/`) lack the kind, it's in `lacking`, and a grid says it skipped it.
- **A flow**: add its page object to `support/app.mts`, of roles and labels, then write the spec against that. A locator that needs a class says so in one named constant, as `camera.mts` does for the map's markers, which have no role.
- **Data as of now**: add a `shifted…` that gives the JSON from `now`, and a `route…` that answers a page with it. No test names a date: what a test needs today, it makes from `Date.now()`.
- **A harness lesson**: fix it in `support/`, prove it in `harness.browser.mts`, and add a line below.

## What will bite you

1. **A throwaway WebKit context loses Cache Storage between loads**, unless a service worker is active, as real Safari does in non-persistent storage. Your synced things are kept there (`reminders-v1`, `/prefs.json`), so a WebKit spec that writes them and loads again uses `persistentContext`. A context of `contexts.mts` that loses them fails its test, saying so.
2. **A browser cancelling a proxied POST once crashed the site's server** and orphaned its Worker. It's survived now, and `fixture.cancelled` says which; a reload mid-save is fair game.
3. **Chromium's default headless shell hangs on the map's WebGL** on some machines. The config runs the `chromium` channel, the new headless mode.
4. **WebKit's page clock starts over in a reloaded document**, and `clock.runFor` fires every frame of the map, taking minutes for an hour. Go on with `clock.fastForward` in 15 s steps, and across a reload set the time with `skewClock`, which is kept in sessionStorage. No page clock reaches the Worker (`/__clock`) or a service worker.
5. **Playwright's WebKit stamps positions in microseconds.** The contexts of `contexts.mts` put them right; one made by hand needs `prepare(context)`.
6. **`context.route` turns off Chromium's HTTP cache**, which distorts anything timed on a warm load. Time those through the site's server instead (`fixture.requests`).
7. **Once a service worker controls a WebKit page, a route intercepts nothing.** Block service workers (`serviceWorkers: "block"`) unless the worker is what's tested, and then fail things at the site's server (`setStatus`, `setPortal`, `setOffline`, `setDelay`). `routed` fails a test whose route never fired.
8. **No local Worker may ask the laundry vendor**, or 25Live, for anything. `startWorker` loads the guard for every spec; never start `tests/worker/serve.mts` any other way.
9. **Every context is cut off from the internet** by a dead proxy that only `127.0.0.1` bypasses, set in the config's `use` and again by `phone` and `desktop`, so the origin is `127.0.0.1`, never `localhost`. The iOS Simulator is not cut off: keep its specs to pages that ask only this machine.
10. **Offline is two things**: the server unreachable and the browser told so. `setOffline(context, fixture, true)` does both; a route still answers an offline browser, so abort it too.
11. **A build from the fixtures has no map tiles**, so its map never loads: skip what needs the camera with `test.skip(!hasTiles, …)`.
12. **Headless pages never say they're hidden.** `hide(page)` and `show(page)` say it for them; frames still run while hidden, as they wouldn't.
13. **Mobile Safari through safaridriver** has no init scripts, no routes, no real touches, and storage that's gone with the session.
14. **A test marked as failing passes on any failure**, its own setup's included. Mark late, just before the assertion that states the bug, and read the failure once with the mark off: `test.fail()` deleted, `test.fails(` as `test(`.
15. **Two builds, two kinds of data.** The repository's `src/` has the real nightly data, with tiles; CI builds from the fixtures (`NOTUNH_OFFLINE=1 node scripts/inputs.mts` copies them over `src/`, so do that in a copy of the checkout, never in yours). A new spec passes against both: what it needs, it finds in the build by what it is (`support/data.mts`) or makes as of now. The older single-feature specs (`tests/browser/*.browser.mts`) assume the fixtures, and some fail against real data.
16. **A property marked as failing whose counterexample is rare passes now and then**, which is a red run. Pin the counterexample a search found as the property's `examples`, as TRIP-03, TRIP-12, and TRIP-18 do, and run the file a few times.
17. **A service worker in control serves the build's data**, not a route's, so a spec that routes data and then reloads under the worker sees the build's again.
18. **Memory.** Each worker is a browser drawing a map, and each booted simulator gigabytes: two workers, one engine at a time on a laptop, one simulator, shut down after.
