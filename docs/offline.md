# Offline first, updated live

Every page opens from cache, code and data both, and the service worker (`src/sw/`, built to `/sw.js`) checks the network behind it. New data swaps in live; new code reloads the page quietly out of view. No prompts.

## A page's head is its release manifest

`src/shell/manifest.mts` reads a page's `<head>` into a `Build`, which page and worker both go by:

- `<meta name="release">` is when it was built, `<meta name="published">` when it was published again, as a rollback is. Releases are ordered by the later.
- Its code: scripts, stylesheets, icons, the web manifest, and code loaded later (MapLibre's worker, PostHog), which `vite.config.mts` adds as prefetches by following dynamic imports. Every npm package is its own chunk, so an app change leaves MapLibre cached.
- A link per bundled JSON file, by `data-name`, hashed like code, so the HTML says exactly which code and data a page is. A script after them fetches each during parsing, and the first load takes that response (`src/shell/observed.mts`); not preloads, as Safari never hands a preload to `fetch()`.

Absolute URLs (canonical, `og:image`) aren't part of a build, so the worker neither stages nor keeps them.

## Loading data

Pages read data through `latest(name, format)` (`src/shell/build.mts`), a reactive slot that swaps in whatever file the newest build names once it's loaded. Every immutable file, a slot's or one loaded later like a dining menu or a term's sections, is a `resource` of bruh's (`bruh/time`) with the page's policy (`src/shell/observed.mts`):

- A file is read by its format ([storage.md](storage.md#versions)): its version, and that version's schema. A bare schema is a format of version 0, as every file but the model is. Schemas check shape and provenance, trusting big arrays of our own making.
- A file failing its schema is a failed load. A load is abandoned after a minute, and retried after 5 s, 15 s, 1 min, then every 5 min while the page is in view, and at once on coming back into view, until it loads or isn't wanted. Retries use `cache: "reload"`, which the worker honors, so a bad cached copy is replaced.
- A file of a newer version than the code reads is never asked for again: only newer code reads it, and its retries fail at once.
- A page waits for its slots' first loads; one with a fallback (the map's model) starts with it if the first try fails.

**What may mix.** Files from different builds meet in a page, so each pair either matches within one file or joins only by what lasts:

| Pair | Rule |
|---|---|
| A file and the code reading it | Must match: its format, version and schema, is checked on load |
| Style and its sprite and fonts | Must match: one folder named by their hash |
| Dining, courses and prerequisites indexes and their files (programs included); tiles manifest and its folder | Must match: named by content |
| Timetable and model | May mix, by stop and route ids. A route keeping its id through a new path keeps its old times until relearned |
| Timetable, walk network, gazetteer, places, tiles, events, parking areas | May mix, by coordinates and gazetteer names |
| Style and tiles | May mix, by layer name: a renamed campus layer draws nothing until matching tiles arrive |

## Taking in a newer release

The worker serves a page from cache and fetches it behind by its own path, never the shared address opened. A newer copy is **staged**, and promoted only once everything it names is kept:

- every file the head names, and every `required` file its data asks for (the map's `style.json`);
- each is what its name says (`isKeepable`): `.js`, `.css` and `.json` answer as such, and nothing hashed answers as HTML, so a sign-in page answering 200 at a hashed URL is served but never kept;
- each arrives whole within a minute, or the release is abandoned.

Then open windows are told. Each changed data file loads into its slot, keeping the trip, page, and camera; tiles and style update in place. That holds when code differs too, as a file is read by its format as it loads: one the code running reads is swapped in, upgraded if it's of an older version, as after a rollback; one of a newer version, or that doesn't fit, is tried once and left for the reload, still kept in the cache for it. So a change of shape fails a schema, and a change of meaning under the same shape must bump the file's version. If code differs, `src/shell/lifecycle.mts` reloads the page next time it's out of view and not busy (riding a bus sets `isBusy`), or at once if it already is. State in `src/shell/state.mts` survives the reload.

Pages also check on coming back into view and every 15 minutes in view; after an hour away, or on a new day, one starts fresh, as a new visit: the map takes up no trip from before, and opens on its home rather than the page it was left on (`isNewVisit` and `isLeftOver` in `src/shell/lifecycle.mts`). A copy published before the one kept, as from a lagging edge, is ignored, which is why rolling back means publishing again ([deploying.md](deploying.md#rolling-back)).

The worker is bruh's shell (`bruh/sw`) under notunh's policy (`src/sw/worker.mts`: which page each address opens, what's a page, an icon, a hashed file or live, the home page offline, the quota's rungs, and the listeners). The shell keeps two contracts apart: **answering is best effort** about the cache (a failed put, full quota, or cache that won't open never fails a response), and **staging is strict** (anything that can't be kept, or answers as the wrong kind, keeps the release out). A write whose body stalls is abandoned at one minute, so neither holds up the other.

**A first visit** is loaded before the worker controls it, so the worker saw none of it. Once it takes over, the page asks it to revalidate (which stages what the head names) and tells it every file of the origin it loaded before, as each finishes (a `PerformanceObserver` in `src/shell/build.mts`); the worker keeps each it would have kept had it answered it, from the HTTP cache. So the map's tiles, sprite and fonts, a day's menu, and a term's sections seen on a first visit are there offline after it.

**Offline, a page not kept** is answered with the front door at its address, which says so there and reloads once the device is back online (`index.html.tsx`); it goes on to the map only from its own address. Images of the origin the worker doesn't keep (building photos through `/api/photo`) are fetched by the worker, through the HTTP cache, as WebKit loads a request a worker leaves alone past it.

## Retention

One Cache Storage cache keeps the closure of every generation in use, and nothing else (bruh's shell):

- each cached page's current and previous copy;
- whatever open windows say they run, via a `MessageChannel` census with a second to answer;
- what each generation's data asks for through `Retain = { required?, files?, folders? }`. The worker knows nothing else of the data.

Writes and prunes share one queue, so nothing is kept mid-prune. Pruning runs after a newer page is kept, on activation, and when the quota is hit. There's no LRU or byte cap: the worker keeps only pages, `/assets/`, `/data/`, icons, and the front door's picture, about 14 MB with two generations per page, against a 1 GiB floor quota.

On `QuotaExceededError` a put climbs a ladder: prune, then the rungs `src/sw/worker.mts` names (`SURRENDERABLE`): drop all tiles, then the style's fonts and sprites, each rung once per storm (till a put succeeds or a page is taken in), past the top answering uncached. Pages, what they name, and the style JSON are never surrendered.

The cache says the version of what it keeps in its name (`app-v2`), bumped when that changes meaning; activation deletes its older versions' caches and no other: not a newer version's, nor `reminders-v1` ([reminders.md](reminders.md)). If an open tab's hashed file is gone (404, or offline with no copy), the worker reloads that tab once, since old code can't recover by itself; a page that answers the census retries its own files instead.

Behind the worker, pages are fetched `cache: "no-cache"`, and hashed assets are immutable (`public/_headers`). A page and its staging share an in-flight download, which Safari would otherwise make twice. Live data (`/api/*`, Umo, elsewhere) bypasses the worker. Usage events (`src/shell/usage.tsx`) go straight to PostHog; those made offline are lost if the page closes first.

## Old tabs and the origin

What's promised is a count of generations, not a span of time:

- **Browser**: each page's current and previous copy, plus whatever open windows report. A frozen or back-forward-cached window is covered only back to its page's previous generation.
- **Origin**: the current and previous build's tile and style folders; dining, course and prerequisite files per [storage.md](storage.md).

So two quick releases can leave a tab two generations behind, its uncached files 404ing until it reloads; accepted.

## iOS and Safari

- Safari deletes a site's script-writable storage after seven days of use without a visit; Home Screen apps are exempt. Pages then load as a first visit, and synced things come back from the Worker ([storage.md](storage.md#your-things-kept-for-you)).
- iOS 16.4 gives an origin about 1 GiB; Safari 17+ about 60 % of disk, 15 % in other apps' web views. Past the overall quota Safari evicts whole origins, least recently used first.

## Tests

- `tests/shared/format.test.mts`, `tests/shell/build.test.mts`: formats of any version reading data of any other, and an open page through runs of builds whose files it reads, upgrades, or leaves for the reload.
- `tests/shell/sw.test.mts`: the worker against an in-memory world, with a named regression for each sequence that once broke it.
- `tests/shell/sw.model.test.mts`: against a model over generated sequences of releases, windows, offline, full quotas, sign-in pages, stalls, restarts, and frozen windows.
- `npm run test:browser` (`tests/browser/sw.browser.mts`): release sequences in Chromium and WebKit, including a rollback, a release whose data is of a newer version than an open tab's code reads, and an upgrade from a real earlier release built from its own commit.
