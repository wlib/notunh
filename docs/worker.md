# The Worker

`worker/`: [Hono](https://hono.dev), Drizzle on D1. It runs only for `/api/*`, laundry rooms' addresses, `/p/<id>`, the map's pages, `/map/<kind>/…`, and their cards, heading and summarizing each as what it's of ([search.md](search.md)) (`run_worker_first` in `wrangler.jsonc`); the rest is static.

## Crons

`worker/` matches the cron strings in `wrangler.jsonc` exactly, so change both together. Each job is split to stay small per invocation.

| Cron | Job |
|---|---|
| `* * * * *` | Buses: polls Umo's vehicles six times, 10 s apart (`worker/buses.mts`) |
| `*/5 * * * *` | Umo's predictions for routes with a bus out (`worker/predictions.mts`) |
| every minute but every fifth | Laundry: a quarter of the rooms each minute, so each room every 5 min (15 min from 1 to 6 AM) (`worker/laundry.mts`) |
| `17 8 * * *` (4:17 AM EDT) | Prune, then start Observations and Inputs, and Map data on Mondays ([deploying.md](deploying.md)) |

Bus samples are one gzipped row per source per minute polled (`src/transit/observations/raw.mts`), failed polls and empty ones included, so "no bus out" differs from "no answer". Requests to Umo and GitHub say `notunh/1 (+https://notunh.app)`. Retention days are `vars` in `wrangler.jsonc` ([storage.md](storage.md)).

## API

`worker/api.mts`, with the social procedures in `worker/social.mts`. Bodies are Valibot-checked. Private routes take `Authorization: Bearer $BUILD_TOKEN`, else 401.

What pages and the service worker call are procedures, the `api` object in `worker/api.mts`: plain async functions of their arguments, each reading the request as Hono has it through bruh/rpc's `context()` before it first awaits (`call()` in `worker/procedure.mts`). bruh/rpc's `serve` answers them at `POST /api/<name>` with a JSON array of its arguments, with what it returns as JSON (204 for nothing). A refusal a person can expect for doing what they meant to, as a wrong code, an event that's full, or one gone or too far ahead, is the procedure's value, `{ refused }` with its words (`REFUSALS` in `worker/social.mts`), which the page shows as they are. Any other is a Response thrown (`refused()`), its words as text under its status: a check that fails (400, saying what's wrong), a wrong secret (401), a feature switched off (503), or too much from one address (429), which the page gets as bruh/rpc's `Refused`, or as an error for 429. A limit a person meets, as ten events a day or eight codes an hour to an address, is 403, so its words are shown alone. Pages call them through `#api` (`src/shell/api.mts`), bruh/rpc's `remote`, typed by the Worker project's declarations (`npm run typecheck` emits them into `.types/`): `package.json`'s `imports` map `#api` to that proxy under the `browser` condition and to `worker/api.mts` under `workerd` and by default, `workerd` first, as wrangler bundles with `workerd`, `worker`, and `browser`. A device's calls bear its id and secret as `Authorization: Bearer <device>.<secret>`, or its `notunh-device` cookie (`worker/session.mts`), which a command renews.

| Route | Auth | |
|---|---|---|
| `GET /api/health` | public | When each table's rows start and the last was stored, and the day each model runs through |
| `GET /api/rows/:name?day=…&after=…` | token | A page of rows from one table in `worker/rows.mts` |
| `GET /api/models/:name` | token | The latest `buses` or `laundry` model, with its revision |
| `POST /api/models/:name` `{ expect, state }` | token | Stores only if the latest revision is still `expect` (`null` for none), else 409; `finals` is stored this way too |
| `GET /api/feeds`, `GET /api/feeds/:id` | token | Timetables acquired, earliest first; one's converted JSON by SHA-256 |
| `POST /api/feeds` (form) | token | Acquires a timetable unless it's the last one acquired |
| `GET /api/derived/:name?day=…` | token | The manifest of a day's `visits`, `statistics`, or `evaluation`, or `null` |
| `PUT`/`GET /api/chunks/:generation/:part` | token | One part of a generation |
| `POST /api/derived/:name` `{ day, identity, generation, parts }` | token | Commits a generation once every part is stored, else 409 |
| `GET /api/storage` | token | D1's bytes and rows per table, counted on demand |
| `GET /api/laundry/rooms[/:id]` | public | [Laundry](#laundry) |
| `GET /api/photo?src=…&w=500\|1280` | public | A photo the served build's profiles show, by its address there, fetched as published, made no wider than `w` with the Images binding as the best of AVIF, WebP or JPEG its `Accept` names, and kept at the edge and in browsers for good; any other photo or width is 404, so it's neither an open proxy nor a way to run up transformations, and a source failing is 502 (`worker/photos.mts`) |
| `GET /api/rooms/:day[/:space]` | public; says more to a verified device asking as itself | A day's bookings from 25Live, of the map's rooms or one of them ([courses.md](courses.md#rooms-to-book)) |
| `GET /api/finals/:term` | a device with a verified UNH address; anyone else 403 | Every section's final in a term, as stored nightly ([courses.md](courses.md#finals)); `private, no-store` |
| `/p/:id`, `/map/<page>`, `/map/card/<page>` | public | A shared page headed with what it's of, and its card ([deploying.md](deploying.md#search-and-sharing)) |
| `GET /api/calendar/{event/<id>,series/<slug>,section/<term>/<crn>}.ics` | public | A calendar file of an event, a curated series, or a section's meetings ([recurrence.md](recurrence.md#calendars-out)) |
| `GET /api/calendar/feed/<token>.ics` | the token | A person's feed, their saved sections and the events they host or go to, by the token kept as theirs; any other is 404 |
| `POST /api/calendar/fetch` `{ url }` | public, rate limited | Someone's own calendar feed, fetched for a browser that CORS keeps from it and handed straight back; only a public https host by name, nothing kept or logged ([recurrence.md](recurrence.md#a-calendar-in)) |

| Procedure | Auth | |
|---|---|---|
| `pushKey()`, `reminders(sent, subscription?)`, `forgetDevice()` | device | [reminders.md](reminders.md#routes) |
| `pinsFrom(day, days)`, `pin(id)` | public; says more to the device asking as itself | The pins on a day or some days from it, public ones and, to a device asking as itself, its person's and those it's going to; and one, or nothing for one gone or two hours past its end |
| `asks()` | the device asking as itself; none for no device | The pins whose times it marked, still to have one set, soonest first, as You lists them |
| `makePin(pin)`, `editPin(id, pin)`, `mark(id, time, marked, subscription?)`, `setTime(id, time)`, `setGoing(id, going)`, `report(id)`, `deletePin(id)` | device | Make, edit (host), mark a time, set the time (host), go, report, delete (host) |
| `linkCode()`, `linked(code)`, `approve(code)` | device | A code to link devices, its standing, its approval |
| `sendCode(address)`, `verify(address, code)` | device | A code emailed to a UNH address, and its check, which may join the device to the address's person |
| `me()` | device | Who the device is |
| `state(entries, asked)` | device | Your things: the latest entry of each key written since the device last asked, merged in where newer, by version first (`absorbedByVersion` in `src/shared/sync.mts`, over bruh/merge's `absorbed`); answers with all the person's things ([storage.md](storage.md#your-things-kept-for-you)) |
| `session()` | cookie | The device's id and secret, for a browser whose storage lost them; nothing (204) where the cookie keeps none |

Main's routes before the procedures (`/api/state`, `/api/pins…`, `/api/link…`, `/api/email…`, `/api/me`, `/api/session`, `/api/push/key`, `/api/reminders/:id`, `/api/push/devices/:device`) are still answered as they were, each rewritten as its procedure, for pages of before still open ([rollout.md](rollout.md)).

Scripts use `scripts/worker.mts`: `node --env-file=.dev.vars scripts/worker.mts health|storage|rows <name> [day]`, `--local` for `npm run worker`.

**Locally**, `npm run worker` simulates Email Service: a code is logged ("send_email binding called"), its text written under `.wrangler/tmp/`, and nothing sent. A local D1 from before `0004_social` (a `votes` table, no `devices.push`) fails social commands; `wrangler d1 migrations apply notunh --local --persist-to <folder>` and `wrangler dev --persist-to <folder>` start one afresh.

Learning runs `main`'s code against the deployed Worker, so a route change meets the old Worker during a deploy: make it one the old Worker refuses (a missing route, a rejected body) rather than misreads, so learning stores nothing that night and the inputs carry the stored model.

## Reminders

Each device's reminders are a SQLite-backed Durable Object, `Reminders` (`worker/reminders.mts`), whose alarm forecasts a run from recent `samples` with the site's own timetable and model, and pushes when its bus is near. It's told a time, a lead, and the run and stop, never where the trip goes ([reminders.md](reminders.md)).

## Schema changes

Edit `worker/schema.mts`, run `npm run db:generate`, commit the migration in `worker/migrations/`.

Deploys apply migrations while the previous Worker still serves, so a migration must leave it working: add with defaults, and drop only what it no longer reads. A drop the previous Worker still needs waits in `worker/migrations/after-deploy/`, which wrangler doesn't read ([deploying.md](deploying.md#dropping-visits)). `tests/worker/migrations.test.mts` applies the chain to the deployed schema with rows in it and checks it ends at `schema.mts`.

## Laundry

The rooms' Speed Queen machines report to LaundryConnect (`laundryconnectlive.com`), which has no CORS, so pages ask the Worker. Vendor etiquette is a hard rule:

- The collector sends no header of ours, User-Agent included, and polls each room at most every 5 minutes.
- A room's live request forwards the asker's own User-Agent, never a synthesized one.
- Nothing else contacts the vendor.

Routes:

- `GET /api/laundry/rooms`: every room's free counts from D1 alone, edge-cached 5 minutes, so the list never reaches the vendor, and never kept by a browser (`no-store`). Counts whose rooms were last seen over 30 minutes ago say when they're from. The pages ask it every 5 minutes while shown, and after a failed ask again in 15 s, then each minute.
- `GET /api/laundry/rooms/:id`: the room live, edge-cached 30 s and never kept by a browser, falling back to the collector's last record (marked stale).
- `/laundry/<room>/`: the laundry page for each room in `src/laundry/rooms.json`, headed as the room (`worker/preview.mts`); other `/laundry/…` paths 404. `vite.config.mts` routes the same in development.

The collector writes changes to `transitions` and `latest`, each poll to `polls`, and a snapshot per room to `room_snapshots`, in epoch ms. D1 allows 100 bound parameters a statement and 50 queries a run, so a round writes at most 168 changes, leaving the rest for the next.

`src/laundry/infer.mts` decides what to claim per machine: a running machine's countdown is trusted while it reports, a quiet one past its end is probably done, and a finished one stays done until its door opens.

**Usual busyness.** Inputs runs `scripts/laundry/model.mts` nightly, folding each whole day into `src/laundry/model.mts`'s statistics (4-week half-life, as the bus model) and writing `src/laundry/usual.json`: the free count and chance of any free per room, machine kind, and hour of the week. Unwatched stretches are skipped, as are days a room did under 15 % of its usual business (breaks); each hour leans on the room's all-hours average until six hours are watched.
