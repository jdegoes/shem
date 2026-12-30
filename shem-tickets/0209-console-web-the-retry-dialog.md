---
id: 209
title: "Console web: the Retry dialog (C24)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [509, 512, 736, 742, 747, 784, 818, 822, 860, 915, 916]
resolution: null
closed_by: null
---

## Problem

Retry re-invokes the method of a defect attempt, on the attempt's state or the
current one, with a preview that runs itself (and runs again on a new revision),
the purity guard on opening turns, the reach, and the requests the first run
made. Under a given key those are answered from the callees' tables (decision
818); for a keyless attempt they run again, listed as "went out, and will run
again" behind a typed key (decision 822, which amends 818). On a
job's target the dialog names the job and offers it; the removal variant replays
through What-if. One job per target (decision 747): on a job's target "Retry
when a new version is deployed" becomes "Open j-0043". Memory has Retry and no
job (decision 736), and no "Retry anyway" (decision 747). The toast follows the
submitted retry by reading, never attaching.

## Expected

- The dialog per G-UI §4.6.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #208, #205 and #214; needs #245 (S4). Retry is that write (C24 "rests
  on S4"), so the dialog ships only with it. Step 7 of the map's "Order to
  build", after C23 and C31.
- Degraded state (marked on screen): on a connection whose Shem does not serve
  S4 (an older Shem, played by #331's capability stub), Retry shows disabled
  with the reason. Without S17 (#258, a gain) on memory, SQLite and Cluster,
  "Retry when a new version is deployed" is not offered and the gate is the
  typed Retry anyway (decision 747).
- Bulk retry and its canary land with #222, as `describe("retry")` in #222's
  `bulk.test.ts` and `bulk.walk.ts`; this ticket does not wait for it.
- Part of #187 (the umbrella). Terminal counterpart: #353.
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #205 (History, turn detail, links to a turn, export and
  import), #245 (retry a defect attempt, submitted, under the attempt's key),
  #214 (What-if and the reach).
- Gains with (works without, and adds what each brings when it lands): #258
  (serve each actor's code revision: the new-version gate), #222 (the bulk
  dialog and creating a job: bulk retry).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  9, 49.
- Map items: C24 (`research/console-functionality.md`).
- Guide sections: "Retry dialog (§4.6)"; "4.6 Retry (C24)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-34-dialog-retry.png`,
  `web-103-retry-refused.png`, `web-128-retry-names-job.png`,
  `web-131-removal-turn.png`, `web-134-bulk-retry-marked.png`,
  `web-138-retry-current-result.png`, `web-143-job-after-abort.png`,
  `web-144-removal-edit-retry.png`, `web-145-removal-retry-replay.png`,
  `web-146-retry-purity-blocked.png`, and 23 more in the map's trace for C24.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/retry.test.ts`: Story tests of the dialog on the
  attempt's and the current state, the purity guard, the reach, a keyless
  attempt's "went out, and will run again" behind a typed key (decision 822), a
  job's target offering "Open j-0043" (decision 747), memory's Retry without a
  job (decision 736), Retry now only after a passing preview (decision 860);
  without S17 no new-version gate, the typed Retry anyway; S4 not served: Retry
  disabled with its reason; the printed `shem` command shell-quotes a key
  holding a quote, a space, `$(…)` and a newline. `Story.check` over generated
  attempts (opening turn or later signal, keyed or keyless, same or new
  version): "Retry now" is disabled exactly when the purity guard says so (a
  short budget under `npm test`, the full one under `npm run properties`).
- **Integration:** `test/integration/retry.test.ts`: the real Shem client
  through the core and the web backend, against #331's throwaway `shem dev`
  SQLite app with the sample shop and its incident, a retry of `o-48213`'s
  attempt after v15 succeeds once under a double submit, the toast follows it by
  reading, and the printed command run as is does the same; on #331's capability
  stub (`test/fixture/capability-stub.ts`) of a Shem without S4, Retry is
  disabled and no route is called.
- **System:** `test/system/web/retry.walk.ts`: Playwright over the real `shem
  console --web`, keyboard only: on the attempt, on the current state, keyless,
  on a job's target, after a later-signal defect, and disabled on the stub
  connection. Use cases 9 and 49 are run end to end by #269; parity with #353 by
  #334.
- Lands with #258: `describe("new version gate")` in `retry.test.ts` and
  `retry.walk.ts` (the gate opens on the running revision).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
