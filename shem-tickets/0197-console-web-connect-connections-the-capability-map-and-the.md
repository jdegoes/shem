---
id: 197
title: "Console web: Connect, connections, the capability map and the project file (C1 to C3)"
state: closed
kind: feature
area: [console, console-web, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916, 980, 981, 982, 983, 984, 985, 986, 987]
resolution: "Connect, the capability map (probed) and the project file, with every Done-when item run, Golem under #198's npm run golem guards and cloudflare-local serve after #413; the served map is a todo naming #253"
closed_by: agent
---

## Problem

Connect lists targets (a local `shem dev` or `serve` found on its port, saved
connections to staging and production, Cloudflare and Golem with their own
credentials), shows what each provider serves (C2) and reads the shared project
file (`.shem/console.json`, C3: shared settings, check definitions, pinned
notes) while personal settings stay in `~/.config/shem/console.json`.
`viewConnect` is the reference; `web-216` shows the "old Shem" error.

## Expected

- Connect, add and test a connection, the switcher, and the capability map read
  from S12 when it exists and probed from today's routes until then.
- Pinned notes on actors and types (C3, `web-51`).
- Every screen decides what to show from the capability map, never from the
  provider's name.
- A read-only token's role shown on Connect (`web-288`); a module loaded in
  memory as a connection kind (C1).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #191 and #195. Step 2 of the map's "Order to build".
- Degraded state (marked on screen): until #253 lands the capability map is
  probed from today's routes, and Connect marks it "probed".
- Part of #187 (the umbrella). Terminal counterpart: #343.
- Depends on: #191 (`shem console --web`, the local server the browser talks
  to), #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #253 (a
  route listing what a provider serves).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  29, 38.
- Map items: C1, C2, C3 (`research/console-functionality.md`).
- Guide sections: "Connect (§1)"; "1 Connect (C1, C2, C3)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-01-connect.png`,
  `web-02-connect-first-run.png`, `web-03-connect-capabilities.png`,
  `web-04-connect-error.png`, `web-05-connect-401.png`,
  `web-51-pinned-note.png`, `web-84-settings.png`, `web-114-cluster-events.png`,
  `web-115-golem-overview.png`, `web-130-cluster-overview.png`, and 6 more in
  the map's trace for C1, C2, C3.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/connect.test.ts`: Story tests of add, test and switch a
  connection, pinned notes (C3, `web-51`), and (`Story.check`: a short budget
  under `npm test`, the full one under `npm run properties`) over the project
  file's and personal settings' Schemas; `test/unit/no-provider-names.test.ts`:
  a static check that no file under `src/` branches on a provider's name, so the
  capability map is the only switch.
- **Integration:** `test/integration/capabilities.test.ts` (this ticket's file;
  #262 to #265 each add a `describe` block): the capability map probed through
  the real Shem client against #331's throwaway `shem dev` SQLite app, and
  memory, matches what each serves. `test/integration/connect.test.ts`: a
  read-only token's role on #331's gated variant (`web-288`); the "old Shem"
  error (`web-216`) against #331's capability stub playing an older Shem; a
  module loaded in memory as a connection (C1). Under `npm run properties`, the
  map against Cluster, Cloudflare local and Golem, each test starting its own
  throwaway server through that provider package's harness (Golem under
  #198's `npm run golem` and its guards, decision 983; `shem serve
  --provider cloudflare-local` open on loopback since #413). Degraded: Connect
  marks the map "probed". Gain: a `describe("served map")` block, landing with
  #253, reads it from the route.
- **System:** `test/system/web/connect.walk.ts`: Playwright, keyboard only:
  first run, add a connection, test it, switch, a pinned note (`web-51`), the
  "probed" mark. Use cases 29 and 38 are run end to end by #269; parity with
  #343 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: built on the earlier agents' WIP (decisions 980 to 983).
  Connect's Logic, screen model, capability probe, project file and
  settings are in the core, host-free for #343. The web backend serves
  them at `/console/settings*`, and the store moved to `src/shared/`.
  Live views poll by the map's `pollable`, not by `provider === "golem"`.
- Unit: `connect.test.ts` (Stories, notes, file-class laws, `Story.check`
  of 200 runs, or 3000 under `npm run properties`, seed 197) and
  `no-provider-names.test.ts` pass.
- Integration: `capabilities.test.ts` (SQLite dev, memory, an
  unreachable server, an absent type) and `connect.test.ts` (a reader's
  role, the older Shem, a module in memory through the backend, no
  token in the file) pass. `describe("served map")` is a todo naming
  #253.
- Properties: the `integration (full)` tier,
  `capabilities-providers.test.ts`. Cluster's sample runner (with
  `$SHEM_CLUSTER_INSPECT_TOKEN`) matches and refuses without the token.
  Cloudflare local runs through `code/shem-cloudflare/test/serve-inspected.mjs`
  (Miniflare, inspection behind a bearer). The map matches, and it fails
  closed with no token or a wrong one. `shem serve --provider
  cloudflare-local` answered 403 on loopback inspection, a Shem bug
  (the guide says open on loopback), filed and fixed as ticket 413.
  Since that merge, its test checks the map against it, every
  capability. Listing is off there, a 501 with its `instead`, and the
  map says so. That is documented, not a bug. The Shem guide's
  inspection routes (`code/shem/src/shem/README.md`, near line 2257)
  say Cloudflare listing needs "an account id and API token (`host`'s
  `api`, else 501)". The website's Cloudflare page
  (`providers/cloudflare.md`, near line 126) says "without it,
  `GET /<actor>` answers 501". cloudflare-local's `hostApp` gives no
  `api`.
- Golem: `test/golem/capabilities.test.ts` under #198's `npm run golem`
  guards: `SHEM_CONSOLE_GOLEM_OK=1 SHEM_GOLEM_KEEP_LOG=...
  npm run golem -- test/golem/capabilities.test.ts`, with the 32 GiB RSS
  stop at its default. It started a throwaway server of
  `code/shem-golem`'s harness and passed 2 tests: the map matches the
  router's answers, and it fails closed without the token or with
  another one. Exit 0, peak RSS 7.29 GiB. The evidence is in
  `code/shem-golem/evidence/console-capabilities/` (`server.log.gz`,
  `run.log.gz`). One counter, so tickets 106 and 109 do not apply.
- A race found on the way: the TUI gallery's refused-token test
  (`test/integration/tui/components.test.ts`) once stayed on
  "◌ loading" under `integration (full)`. It is ticket 416, the race
  agent's. The rerun named in the final runs below passed.
- System: `connect.walk.ts` (keyboard only: first run, add, test,
  switch, a pinned note, the "probed" mark, axe; the map and form panes
  at 760, 1119, 1120, 1121, 1200, 1280, 1366 and 1440 px with no
  overlap, nothing past its card or the pane, no sideways scroll)
  passes.
- Merged with ticket 200: its cost notice compared provider names in
  six files. Decision 984 (amending 1012 and 1013) gathers what each
  provider does into one table, `cost.ts`'s `TRAITS`, which those files
  read through `traitsOf`. This ticket's `providers` tier is folded
  into ticket 200's `integration (full)` tier, which runs
  `capabilities-providers.test.ts` with the rest.
- Docs: the Shem guide and the website's CLI guide (Connect),
  `code/shem-cluster/README.md` (the inspection token).
- Merged with ticket 340: `npm test` failed at the tui tier (EXIT 1).
  - `keys.frames.ts` counted 2 or 3 `POST /` as writes. Each was the
    capability map's writes probe (`Trigger-At: not-a-time`, refused
    with 400 before any write), which the frame's `capabilities` query
    sends. No key wrote: with the probe alone set aside by that header,
    the test's write check stays and passes 4/4, and the key table is
    unchanged.
  - `fit.frames.ts`'s 2 Connect snapshots (80×24, 140×40) were taken
    before ticket 340 put the command line's facts on every screen's
    last row. Each differs in that row only, blank before and now
    `local · events … · journal not served · writes on · updated`, as
    on every other screen's snapshot (Overview's too, `events …` while
    loading). The new frame is the intended one. Only those two rows
    were changed, and fit passes 55/55.
- Read-only sends only GETs (decision 985, the coordinator's review of
  that fix): a read-only connection's map no longer sends the writes
  probe, and its writes show as off (read-only). `keys.frames.ts` now
  counts every non-GET a read-only frame sends (none) and plants the
  probe back to show the check catches it. `capabilities.test.ts`
  probes `shem dev` read-only and sees GETs only. keys passes 6/6,
  unit and the two integration files pass.
- Merged with ticket 202 (the actor detail): its Golem ask compared
  `provider === "golem"`. It now reads `traitsOf(provider).inspectAsks`
  (decision 984), which only Golem has. The detail's pinned notes sit
  under 202's header. 202's new tests got the `Settings` the notes
  query needs, or `keepPending("notes")` in its Stories.
- Merged with tickets 344 and 417: `npm test` and properties failed
  (EXIT 1) at the integration tier, because 417's new
  `loading.test.ts` had no `Settings` ("Service not found"). Its web
  page layer now has `settingsLayerAt` and its harness layer
  `Settings.direct`. It passes 11/11, and every test layer over
  `coreLayer` now has `Settings`.
- Merged with tickets 221 and 424 (main fb6f057bf). 221's Events
  compared provider names twice in `src/core/events.ts`: no poll on
  `golem` or `cloudflare`, and the notice's words chosen by
  `=== "golem"`. They now read the traits (decision 984): a new
  `pollsForEvents` in `cost.ts` (no poll where a listing wakes every
  object or an inspect applies queued work), and `inspectAsks` for the
  words. Each provider behaves as decision 1133 says. 424 brought
  none. 221's unit and integration Events tests got `Settings`.
- On f74072d1b `npm test` and properties failed (EXIT 1) in 221's
  `events.test.ts`. Connect's probe inspected an actor on Golem, which
  applies its queued update unasked, and its `GET /?events` counted as
  a second ask of the stream on Cluster. Decision 986: the probe
  inspects no actor where `inspectAsks` holds (Golem), and every probe
  request carries `shem-console-probe: capabilities`. The capability
  stub records that header, and 221's test counts the screen's
  requests only. A new `capabilities.test.ts` case probes as Golem and
  sees no inspect. `events.test.ts` and `capabilities.test.ts` pass.
  - Tiers (decision 1126): `git diff --name-only f74072d1b HEAD`
    changes `src/core/capabilities.ts` and `copy.ts`,
    `src/web/connect-backend.ts` and `src/tui/client.ts`, so every
    tier runs, `npm test` and properties. The coordinator stopped
    that run (PID 31064, its tree killed) for one full cycle after
    the next train lands. Until then, on e0b9796db: unit EXIT 0 (599
    passed), `events.test.ts` and `capabilities.test.ts` EXIT 0 (10
    passed).
- The provider tests name their provider, as the product's hosts do.
  `test/golem/capabilities.test.ts` probes as `golem` and records each
  request the probe sends to the real router. It asserts that none
  reaches an agent (`GET /shem/counter/<key>` or its history), and the
  rest of the map matches. Cluster and Cloudflare's checks name
  `effect-cluster` and `cloudflare`.
- Merged main e49847b24 (tickets 435, 432 and 431). Ticket 432's
  `listingTraits` is folded into `traitsOf` (decision 987, amending
  1136, citing 984): `countsFollowStream` and the listing cost read
  `listWakesEach` and `listingCap`, and 432's unit case reads them too.
  Connect's sidebar `current` and 432's `countsAge` both stay, and
  Events keeps 432's `listRoom` width. No new provider-name comparison.
  - Tiers (decision 1126): the merge and fold change `src/core`
    (`cost.ts`, `frame.ts`), so every tier runs once, `npm test` then
    properties, and the Golem capabilities run.
  - On 9fc13af56: properties EXIT 0, every tier (golem actor detail
    and web on Cluster included). `npm test` EXIT 1: one case of
    ticket 417's `loading.walk.ts` on Chromium ("the first reads held:
    ◌ connecting; then ● live", waiting for "◌ connecting" past
    10 s). It passed on Firefox and WebKit under properties, and
    alone on Chromium twice, 5/5 each, so it is a race, reported to
    the coordinator for a ticket.
  - Golem (`npm run golem -- test/golem/capabilities.test.ts`, #198's
    guards, SHEM_GOLEM_KEEP_LOG): the first run's server was not
    ready within 120 s, still downloading Golem's built-in artifacts,
    and ran no test (EXIT 1, peak RSS 0.3 GiB). The one retry passed,
    2 passed, EXIT 0, peak RSS 7.54 GiB. Its server log
    (`code/shem-golem/evidence/console-capabilities/server-9fc13af56.log.gz`,
    run log beside it) lists one `GET` of the agent and one of its
    history, both from the test's own straight read (`servedBy`). The
    probe, named `golem`, sent neither, as its recorded requests say.
  - The `loading.walk.ts` failure is ticket 442 (filed by the
    coordinator). #197 is ruled out. The walk ran as a repeat batch
    under the package's test lock, 20 runs on Chromium each: main
    e49847b24 passed 20 of 20, and this branch at 27fecc9e7 passed 20
    of 20. "◌ connecting" reads only the page's Shem connection, which
    the page's own tracked client sets. Connect's probe never goes
    through that client: the page asks the backend
    (`/console/settings/probe`), and the backend's requests to Shem
    are its own. Then the web tier once (`--repeat web 1`), as
    decision 1126 asks after a failure: 1 of 1 passed, EXIT 0.
  - `SHEM_GOLEM_KEEP_LOG` takes a path (shem-golem's README, and
    `scripts/golem-server.mjs`), so `1` was a misuse, not a bug. Its
    log was written to a file named `1` and moved into evidence. The
    next run sets an absolute evidence path.
  - Merged main at 9f3942d6c (ticket 437's `--changed`). The conflicts
    were the cost import in `actor-list.ts` (both kept: `traitsOf` and
    `countsFollower`), `tiers.mjs` (437's `extends` and `filter`, plus
    this ticket's comment) and DECISIONS.md (main's entries first,
    then 985 to 987). tsc passed. `node test/run.mjs --changed
    9f3942d6c` counted 94 changed files. `tiers.mjs` and core files
    are among them, so it ran every tier: unit, integration, web, tui,
    parity and acceptance all passed, EXIT 0.
