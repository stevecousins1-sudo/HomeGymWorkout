# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Mobile-first PWA for logging gym sessions. React 19 + Vite + CSS Modules on the
front end, Express + Postgres API in `api/`. Deployed on Render via
`render.yaml` (static site + Node API + Postgres).

## Commands

```
npm run dev        # Vite dev server
npm run build      # production build — run before deploying
npm run lint       # see baseline below
npm run preview    # serve the built output
npm test           # unit tests (vitest, test/)
npm run e2e        # the real app end to end (e2e/); add words to filter by test name

cd api && npm run dev     # API with --watch
```

`npm run lint` reports **40 pre-existing errors**. Compare against that
baseline rather than expecting zero; most are `react-hooks` v7 rules firing on
existing patterns, plus `api/` being CommonJS linted as ESM browser code (every
new `require` in `api/` adds one more `no-undef`).

**Tests.** `npm test` covers the pure modules. `npm run e2e` starts a throwaway
Postgres, the real API and a production build, then drives Chromium at 375×667
in Europe/London; it takes about 30 seconds and needs `cd api && npm install
--no-package-lock` first. Playwright is deliberately not a dependency (Render
would install it on every deploy), so point `NODE_PATH` at a global install — in
Claude Code web sessions, `NODE_PATH=/opt/node-tools/node_modules npm run e2e`.
`SHOTS=<dir>` saves a screenshot of each failure. When fixing a bug, add a test
to `e2e/tests.mjs` that fails first.

Test anything involving dates in a non-UTC zone — `TZ=Europe/London node …`, or
`timezoneId: 'Europe/London'` on a Playwright context. The container runs in
UTC, which hides off-by-one-day bugs.

### Running the API locally

`api/db.js` passes `connectionString: process.env.DATABASE_URL` to `pg`. Leave
`DATABASE_URL` unset and `pg` falls back to the standard `PGHOST`/`PGPORT`/
`PGUSER`/`PGDATABASE` variables with SSL off, which is the easy way onto a
local Postgres:

```
PGHOST=/tmp PGPORT=5432 PGUSER=postgres PGDATABASE=hgwtest \
  JWT_SECRET=dev PORT=3999 node server.js
```

Then run the front end with `VITE_API_URL=http://localhost:3999`.

## Deploying

**Always deploy when work is complete — no need to ask.**

Render deploys from the repository's default branch, currently
`claude/create-new-app-URTzX` (there is no `main`/`master`), and `render.yaml`
pins no `branch:` key. So shipping means:

```
git push -u origin <feature-branch>          # keep the branch history
git checkout claude/create-new-app-URTzX
git merge --ff-only <feature-branch>
git push -u origin claude/create-new-app-URTzX   # this is what triggers Render
```

Pushing a feature branch alone deploys nothing. Egress to
`*.onrender.com` is blocked from Claude Code sessions, but if the Render tools
are connected, `list_deploys` shows whether the commit went live. Otherwise say
the deploy is unconfirmed.

The live services were created by hand, not from a Render Blueprint, so editing
`render.yaml` changes nothing on Render: make the same change in the dashboard.
The static site and the API both deploy on push and should ship together. If the front end ships without the API, calls using newer settings
fields return 500; the outbox retries them rather than dropping them, but the
UI misbehaves until the API catches up.

### Schema changes

There is no migration tool. `initDb()` in `api/db.js` runs
`CREATE TABLE IF NOT EXISTS` plus idempotent `ALTER TABLE ... ADD COLUMN IF NOT
EXISTS` on every API boot. Add new columns there. `server.js` exits non-zero if
`initDb()` throws, so a bad migration is a service that will not start.

New `user_settings` fields must also be added to the PATCH allowlist in
`api/routes/settings.js`, or writes are silently ignored. Non-scalar values are
`JSON.stringify`'d, so prefer JSONB columns — a JSONB column round-trips
`true`/`false`/`null` cleanly, which a BOOLEAN column does not.

## Architecture

State lives in one `AppContext` (`src/context/AppContext.jsx`); there is no
store library. Everything a user owns — history, active plan, custom movements,
templates, unit and rest preferences — hangs off `useApp()`.

- **Durability.** Every mutation goes through `src/lib/outbox.js`: written to
  localStorage first, then sent. It never silently deletes an op. An
  unreachable server (no status, 408/429/502/503/504) is retried
  indefinitely; 401/403 holds the queue until the next sign-in; any other 4xx,
  or eight 5xx in a row, *parks* the op in `hgw_outbox_parked`, where the UI
  offers Retry. Ops are tagged with their owner's user id and only sent under
  that account. Settings patches coalesce, but never into the op that is
  currently being sent — its request body is already serialised and the op is
  deleted on success, so a change merged in mid-flight would be silently lost
  (`inFlightId` guards this). Do not add direct
  `historyApi`/`settingsApi` writes for user actions — enqueue them, and
  reconcile optimistic rows via `onOpSynced`. Unsynced workouts are rebuilt
  from the outbox on load (`unsyncedWorkouts()`), not kept in memory.
- **Settings are whole lists**, so writing one built on incomplete data erases
  the rest. `AppContext` therefore renders nothing editable until settings are
  known (`ready`), changes go through `change()` which works from
  `settingsRef`, and anything fetched has still-queued local changes laid over it
  (`local`, `pendingSettings()`, `pendingHistoryEdits()`). Keep all three when
  adding a setting; its default goes in `DEFAULT_SETTINGS`.
- **Offline copy.** `src/lib/cache.js` keeps the last known settings and history
  per user in IndexedDB, shown immediately on launch and refreshed behind it. The
  service worker must not cache `/api/`: it keys by URL, not by account.
- **Creates are idempotent.** A workout carries a `client_id`, unique per user, so
  a retry after a lost response returns the existing row.
- **Plan sessions** are ticked off by `scheduleDate`, passed from Today to the
  overlay and kept in the draft. Workouts started any other way never touch the
  plan.
- **Prescriptions** are parsed only by `lib/prescription.js`; many aren't sets ×
  reps ("AMRAP 12min", "5/3/1 set"). Plan names missing from the library
  ("RDL", "Core") are described in `lib/movementLookup.js` — look movements up
  with `buildMovementMap()`, and never rename them, as history is keyed by name.
- **5/3/1** (`lib/fiveThreeOne.js`) stores only the training maxes someone typed, in
  `active_plan.program.cycles`; later cycles are derived from logged top sets, so
  never write a computed one back. Its sets carry `goal`/`pct`/`plus`, and logged
  exercises carry `program`, which has to survive the draft and the save. The plan
  has `rotate: true`: sessions run in order from the start date, not by weekday.
- **Moving a plan** (`lib/planShift.js`) keeps session order and training weekdays, and
  sets `active_plan.moved` so `repairShiftedSchedule()` leaves the dates alone.
  Sessions are looked up by date, so two must never share one.
- **Exercise notes**: `exercise_notes` is one lasting note per movement name;
  `ex.note` is what was written in that session, kept in the draft and history.
- **Units** resolve through `resolveUnit()`: the movement's own preference, then
  `unit_prefs['*']` (picked for all), then the default (barbell kg, else lb).
- **Dates** are local calendar days as `'YYYY-MM-DD'`. Use `todayISO()`,
  `localISO(date)` and `addDaysISO()` from `utils.js`; never derive one with
  `toISOString()`, which gives the UTC date and shifts a day either side of
  midnight UTC. Plans stored by the old UTC code are repaired on load by
  `repairShiftedSchedule()`.
- **Sign-in attempts** are limited in `api/loginLimit.js`, counted in Postgres. Any
  new endpoint that checks a password or code must call `allowAttempt()` first.
- **Sessions** are JWTs carrying `v`, the account's `token_version`, which
  `requireAuth` checks on every request. Changing or resetting a password must go
  through `setPassword()`, which raises it and so signs out other devices.
- **Backups** (`lib/backup.js`) cover history and every setting. Restoring only adds,
  and validates what it adds, so a new setting needs a rule in `LISTS` or `MAPS`.
- **Recovery codes** are stored only as a bcrypt hash. Accounts created before
  they existed have none; login/refresh return `user.hasRecoveryCode` so the
  Today screen can prompt for one.
- **Drop sets** live on the set they follow: `set.drops = [{ weight, reps }]`
  in the exercise's unit, where the set's own weight/reps are the *starting*
  values. A set with drops is still one set in set counts, but drop work counts
  towards volume — always compute that with `setVolumeLb()` (`lib/strength.js`)
  rather than re-deriving weight × reps, and strip blank drops with
  `cleanDrops()` before saving. Drops are deliberately excluded from e1RM,
  records and progression: they are fatigued reps at a lighter weight and
  would inflate every estimate. A unit toggle must convert drop weights too.
  No schema change — `exercises` is JSONB. The workout screen offers "Add drop"
  only on an exercise's current (first unticked) set, any set already carrying
  drops, and in a ticked set's RPE bar — the set row has no spare width at 375px
  (a long last-session hint leaves ~5px), and a button per set made a long
  exercise a column of identical pills.
- **Supersets** are neighbouring exercises sharing a letter in `ex.superset`.
  Change the exercise list only through `lib/supersets.js` (`link`, `unlink`,
  `move`, or `tidy` after any other edit) or labels go stale. In string form the
  letter is a suffix (`"DB row — 3×10 · superset A"`), so parse and build those
  strings with `parseExercise`/`formatExercise`, never by splitting on the dash.
- **Bodyweight**: `needsWeight()` decides whether a set can be ticked without a
  weight; such sets display as "BW" through `formatLoad()`.
- **In-progress workouts** are snapshotted to localStorage (`src/lib/draft.js`)
  because iOS evicts backgrounded PWAs without warning.
- **Timers** must count off a wall-clock deadline, never by decrementing on an
  interval — background tabs are throttled and the count stalls. See
  `useWorkoutTimer` and `RestTimer`.
- **e1RM** (`src/lib/strength.js`) is the canonical strength metric for records,
  charts and progression. Prefer it over raw weight or volume. Where there's no
  load to go by, `progressSeries()` falls back to reps, or seconds for holds;
  `setStats()`/`recordBroken()` decide records for both the toast and the summary.
- **Pull-ups and dips** (`usesBodyWeight()`) count the body weight logged for that
  day. `history.volume` is stored *without* it, so logging one later applies to
  past workouts: always display volume through `entryVolumeLb()`.
- **Holds** (`lib/holds.js`) keep their seconds in `reps`, with `timed: true` on the
  exercise. Test with `isTimedExercise()`, which also recognises older sessions,
  and pass generated prescriptions through `holdPrescription()` or a plank gets
  "3×12". Custom movements carry the user's choice as `movement.timed`.

### Custom movements

The most repeated source of bugs here. A user-defined movement must reach every
list and every generator:

- **User-facing pickers** merge as `[...customMovements, ...MOVEMENTS]` so the
  user's own movements sort above a 168-entry library.
- **Name-keyed lookups** use `buildMovementMap(customMovements)`, in which the
  user's definition wins a name clash.
- **The generators take the list as an argument**, defaulting to empty:
  `buildWorkoutFromMovement(primary, customMovements)`,
  `buildCustomPlan({ ..., customMovements })`,
  `padToMinDuration(strings, { targetMinutes, customMovements })`.

`equipment` strings are load-bearing, not free text: `'Barbell'` drives the
plate calculator, `'Machine'` drives the no-machines substitution, and both
feed plan scoring. New movements are always defined through the shared
`components/MovementForm`, used by the Movements screen, the workout builder
and the in-workout add sheet — it supplies the fixed vocabularies from
`data/movements.js` and rejects duplicate names.

## iOS / PWA constraints

The primary target is an iPhone home-screen web app, which is more restrictive
than mobile Safari:

- **Orientation cannot be locked.** The manifest's `orientation` member is
  ignored and `screen.orientation.lock()` is unimplemented on iOS.
  `components/RotateGuard` covers the screen in landscape instead. Do not reach
  for the `transform: rotate(90deg)` trick — it leaves `vh`/`vw` resolved
  against the pre-rotation viewport and this app depends on fixed positioning.
- **`env(safe-area-inset-bottom, 16px)` is 0, not 16px**, on phones without an
  inset: the fallback only applies where `env()` is unsupported. Use
  `max(16px, env(...))`.
- **Bottom sheets are height-capped** (`max-height` in `vh`/`dvh`). Any tall
  content inside one needs its own scroll area with the submit control pinned
  outside it, or the button lands off-screen. Prefer `dvh` so iOS measures the
  visible viewport, and use `env(safe-area-inset-bottom)` on anything at the
  bottom edge.
- **Verify layout at real handset heights** (375×667 is the tight case), not at
  a convenient desktop viewport — a form can fit at 900px tall and overflow on
  every real phone.
- The service worker caches aggressively, so a deployed change may need the app
  closed from the iOS app switcher before it appears.
