# Rolling out shared state

How the release that moved reminders onto numbered commands (bruh/propose) and your things onto merged rows (bruh/merge) meets what main ran before it (`0fcd1c3`) when it deploys, and what a later release removes once nothing old is left. What each store keeps is in [storage.md](storage.md); reminders in [reminders.md](reminders.md); linking in [social.md](social.md).

## What changes at once

`npm run deploy` runs `predeploy` (the D1 migrations) and then `wrangler deploy`, which replaces the Worker, its routes and every Durable Object's code together. The browser keeps running whatever pages it had open, with their code, until they're reloaded: a tab, or a Home Screen app resumed from memory, can be a page of before for hours or days. The new service worker installs, skips waiting and claims every page, but a page's own code stays as it loaded. So for a while, pages of before talk to this Worker, and beside pages of this version in the same browser.

| What | Before | Now |
|---|---|---|
| API | REST routes, the device's id in the body or query and its secret alone as the bearer token | Procedures (bruh/rpc's server functions), `POST /api/<name>` with an array of arguments, answered with JSON, `Bearer <device>.<secret>`; the routes of before kept beside them (`worker/legacy.mts`), each run through this Worker as its procedure's own request. No compatibility flag is needed: a procedure reads its request with `context()`, without `AsyncLocalStorage` |
| Your things on the Worker | D1 `state`, a row a key, ordered by the value's format version and then its stamp | D1 `state`, a row a key, with its writer's own stamp (`wrote`, migration `0007_state_wrote`, applied by `predeploy`, which sets it to `at` for every row), ordered the same way (`absorbedByVersion`) |
| Your things in the browser | `localStorage`, a key each, each value saying its own version, and `sync` (this browser's id, each key's stamp, the keys still to send) | Cache Storage `reminders-v1` `/prefs.json`, under its own lock, each value as it came |
| Reminders on the Worker | The object's `device` and `reminders` tables | The same tables, and one `proposer` value (its synchronous key-value storage), written at the first numbered command |
| Reminders in the browser | `reminders-v1` `/reminders.json`, version 3 read by its format, lock `notunh-reminders` | `reminders-v1` `/state.json`, bruh/kept's envelope version 4, lock `notunh-reminders` |
| The service worker's cache | `app-v2`, only older `app-vN` deleted on activation | The same name and rule (bruh/sw's shell over it) |

## Between the migration and the deploy, and while both Workers run

`predeploy` adds `wrote` and sets it to `at`. Until the deploy, and for as long as an instance of the Worker of before still answers beside this one, that Worker writes `state` as it did: value, stamp and writer, never `wrote`. Left so, a row of one device could carry another device's `wrote`, a reading of the other device's clock, and this Worker would order the first device's next writes against it and drop them until its clock passed. So the migration also makes two triggers that give any row written without a new `wrote` its own stamp as its writer's (`state_wrote_on_insert`, `state_wrote_on_update`). This Worker always writes `wrote`, so they leave its rows be. `tests/worker/migrations.test.mts` runs the Worker before's upsert against the migrated table. The triggers go with `worker/migrations/after-deploy/0008_drop_state_wrote_triggers.sql` once no rollback to the Worker of before is wanted (below).

## While pages of before are open

**Against this Worker**, a page of before keeps working: every route it calls is kept (`worker/legacy.mts`), each rewritten as its procedure, asked as the device the old request names with the secret it bears, and answered as the old route answered: a pin made and a link code are 201, a read of nothing is still a 404, a refused reminder a 400 with why, a refusal a procedure now returns (`REFUSALS` in `worker/social.mts`) the old route’s text and status, with a missing event using the original asset fallback, `/api/session` with no device a 204, and `/api/state` answers each entry with its stamp alone, as before. An old reminder set or cancel is one command alone (`remindOnce`), decided by the device's object under the same rules as this version's, as from a proposer it keeps nothing of, so each is decided afresh, as the old routes were; an old write of your things is sent as `state` takes it, by version first. The reads that ask who's asking without a command, a room's bookings and a term's finals (`worker/rooms.mts`, `worker/finals.mts`), take the old page's `?device=` and bare secret too, as well as the cookie (`isVerifiedAsker` in `worker/social.mts`). The calendar routes are as they were. A page of this version reads either back. Each old request through `legacy.mts` is logged as `[legacy] <method> <path> as <procedure>`.

**Beside pages of this version in the same browser:**

- Reminders. Both versions take the same Web Lock, `notunh-reminders`. This version keeps its document at a new entry, `/state.json`, and the first time it reads, it takes in what `/reminders.json` held (main's version 3, or a 2 still there; setting reminders still to be proposed, with the browser's subscription, cancelling ones' cancels still to send) and retires that entry: what it held stays after a first line, `Moved to /state.json`, that isn't JSON. Before it first edits where nothing was kept there, it retires the entry empty. A page of before reads its store by parsing that entry and writes only after reading it, under the lock, so from then on every read and write it makes rejects, and it can neither write over this version's document nor make a device of its own. Until it's reloaded, its reminders, and its pins and marks, which it makes as that device, fail. Until this version first reads in that browser, the page of before works as it did, and whatever it keeps is taken in at that first read. `tests/reminders/store.test.mts` runs main's store (`tests/reminders/older.mts`, from `0fcd1c3`) against this one, each over the other and at once.
- Your things. A page of before writes its keys and `sync` in `localStorage`, which this version never writes; this version reads them to make its first document (a key cleared and still to send is a write of null; each value as it was, whatever version it says), and after that takes in, as that page's own writes with their stamps, each key a page of before has still to send and that's newer than what's shown, by version first, so one of an older version than what's here is never taken, as a page loads and whenever the page of before writes `sync`, which every other tab hears as a `storage` event (`olderWrites` in `src/shell/sync.mts`, so one heard again changes nothing), and sends them. A page of before can't send them itself once this version has retired `/reminders.json`, as its device can no longer be read. `tests/shell/sync.test.mts` writes as main's page did.

**The service worker of before** runs only until the new one activates. Both keep the same cache, `app-v2`, and delete only older `app-vN` ones, so neither deletes the other's or the reminders'. A push it handles after this version retired the reminders' entry can't read the reminder, and shows the plain "Time to head out" notification, as it does for any push it can't word.

**Durable Objects** keep their tables as they were, and keep a `proposer` value once a numbered command reaches them.

## When the old pieces can go

The old routes can go once nothing calls them: **no `[legacy]` line in the Worker's logs for 14 days in a row**, counted from the last one, and no sooner than 30 days after this deploy. Check with `wrangler tail --search "[legacy]"` and the dashboard's Workers Logs. Then, in one release:

1. Delete `worker/legacy.mts` and its mount in `worker/api.mts`, and `tests/worker/legacy.test.mts`; and `olderCredential` in `worker/social.mts`, with its use in `isVerifiedAsker`.
2. Drop `olderWrites` and its listener from `src/shell/sync.mts`; `fromBefore` stays while any browser may still have per-key things never read (it costs a read of a few keys on a first visit).
3. `git mv worker/migrations/after-deploy/0008_drop_state_wrote_triggers.sql worker/migrations/`, which drops the triggers at the next deploy: by then no rollback to the Worker of before is wanted either.
4. Nothing of the Reminders object's: its tables are what it keeps.

Separately, once no Worker from before `codes` (migration `0009_email_codes`) is running and no rollback to one is wanted, `git mv worker/migrations/after-deploy/0010_drop_email_attempts.sql worker/migrations/`, which drops the columns of `emails` that Worker kept its one attempt in. Until then it reads and writes them as it did, and this Worker never names them: `0009` only adds a table, so either Worker runs against the migrated database, and a code sent by one isn't checked by the other, which says to send another. The old `/api/email` and `/api/email/verify` routes run as this Worker's `sendCode` and `verify`, refusals answered with their words and statuses (`REFUSALS`).

The retired `/reminders.json` entry stays: it's what keeps a page of before from writing, and it's a few hundred bytes. A release after the routes are gone may delete it with the per-key `localStorage` things.

## Rolling back

Rolling back past this release isn't a revert:

- The old Worker reads D1 `state` as this version writes it, ignoring `wrote`, and orders it as it did. Its Reminders object reads its tables as this version keeps them and ignores the `proposer` value; a phone of this version would then send what the old object can't read, so its reminders wait.
- The old pages can't read a browser's reminders once this version has retired `/reminders.json`, so the old code would have no device in those browsers, and their things written since are in `/prefs.json`, which it never reads.

So a fix goes forward: deploy a release built on this one. If the old code must run again, give it, first, a reader of `/state.json` and `/prefs.json`, and only then roll back.

## Reminders' store version 5

The release that made Remind me one button and sheet keeps the reminders' document as bruh/kept's version 5 ([reminders.md](reminders.md#laundry)), so a reminder may be a laundry machine's. `Kept` is a `v.object`, which drops a field it doesn't know, so a version 4 page still open would drop a laundry machine's on its next edit; a version of its own is what stops it. It goes out in two releases, neither changing the Worker's reminders:

- **Release A** (`remind-me`) reads version 4's document as it is and writes it as 5 the first time any page or service worker of it reads (`migrate4`), teaches the service worker to word a laundry push and open its room, and offers no laundry. From that first write on, a version 4 page still open gets bruh/kept's `VersionError` on every read and edit: its reminder controls fail and set nothing, and its watches go on at the Worker. A version 4 service worker handling a push before A's activates can't read the reminder, and shows its plain notification, as for any push it can't word. Its only Worker change is a new social procedure, `asks`, which pages of before never call. Revoked notifications no longer drop reminders: the Worker is still told to forget the device, once, while it holds a watch.
- **Release B** (`remind-laundry`) offers "Remind me when done" on a laundry machine. It deploys no sooner than 24 hours after A, by when A's service worker, which skips waiting and claims, has replaced version 4's on every phone that opened notunh, so no version 4 service worker ever has to word a laundry push it can't read; the worst case is its plain notification.

No rollback past A: older code reads a version 5 document as nothing to edit, so no reminder is set or cancelled from the phone until A or later is back. A fix goes forward.

## Verified, and not

Tested in Node: the old routes against this Worker's procedures, objects and documents, answered as main's did; main's reminders store against this one under one lock; a page of before's writes of your things taken in, by version; browsers and tabs on code of different releases never writing over what newer code wrote (`tests/shell/sync.test.mts`, `tests/shared/sync.test.mts`); the migration and the Worker before's writes against it, the triggers and their drop; objects of before with watches under way, owed and retried pushes, a migration that fails part way, and an eviction after a receipt; and linking while either person's things are written, interleaved at every read and write of D1. Not verified on the real platform: the migration against D1 itself, its triggers among them (D1 runs SQLite's, which these are written for, but wrangler's own splitting of the file wasn't run), workerd's transaction and output gate, real D1 concurrency, Cache Storage and Web Locks shared between a tab of before and one of this version in Safari, Chrome and Firefox, the two service workers over one cache in a real browser, and how long real pages of before stay open.
