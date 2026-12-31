---
id: 442
title: "Console web: the loading walk's \"◌ connecting\" wait timed out once under the full web tier"
state: closed
kind: test
area: [console-web, tests]
assignee: console-loading-connecting
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

In #197's `npm test` on 9fc13af56 (main e49847b24 merged), ticket 417's
`test/system/web/loading.walk.ts` failed one case on Chromium. The case
was "the first reads held: ◌ connecting; then ● live":

```text
TimeoutError: locator.waitFor: Timeout 10000ms exceeded.
  - waiting for getByText('◌ connecting').first() to be visible
 ❯ frame test/system/web/loading.walk.ts:36:59
```

The same walk passed under `npm run properties` on Firefox and WebKit.
A repeat batch of 20 runs under the test lock passed 20 of 20 on main
e49847b24 and on #197's HEAD.

The agent on #197 ruled out #197's own change from the code. "◌ connecting"
follows only the page's own connection state, and Connect's capability
check goes through the backend's probe, never through the page's
client.

So the walk has a race that shows only under the full tier's load.
Inference, not verified: under load the page's first answer can arrive
before the walk looks for the frame, if the hold it sets up does not
cover every read that ends "connecting".

## Expected

The walk holds every read that decides the connection state until it
has seen "◌ connecting", so the frame cannot pass before the walk looks
for it, at any load.

## Plan

- Read the walk's `opened(path, hold)` and the page's connection state.
  Find a read the hold does not cover, or an answer that ends
  "connecting" without one.
- Make it fail first: a planted delay on the walk's side (it looks for
  the frame only after a wait), which must show the same timeout.
- Fix the hold, not the timeout. Decision 1126's scope: unit, web and
  parity if `src/web` changes; the walk's file and unit if only the
  test does.

## Done when

- The planted delay fails the case before the fix and passes after it.
- A repeat batch of 20 runs of the web tier's loading walk, under the
  lock, passes 20 of 20, and one full web tier passes.

## Log

- 2026-12-31: filed by the console's lead from #197's report: run log
  scratch `npm-test-16.log`, plus its repeat batches on main and on the
  branch.
- 2026-12-31: two fresh reproductions on ticket 438's branch, the same
  timeout at `loading.walk.ts:36`, no other file failing. One was a
  serial web tier on main 097bde5db (`--repeat web 1`, failed in
  500 s). The other was the web tier at 3 files at a time (failed in
  172 s). Taken by console-loading-connecting from main 71afbec3c.
- 2026-12-31: the read the hold missed is the events stream. Both
  `tracked`'s answers and `eventsOpened` (`src/core/client.ts`) set the
  connection to connected. The case held only the lists
  (`/connections/local/shem/(counter|cart)?`), so once the page's
  `EventSource` on `/connections/local/events` opened, "◌ connecting"
  was gone. A walk that looked late missed it.
- 2026-12-31: failed first. The walk now waits 1.5 s after the page
  loads before it looks (`LOOK_AFTER_MS`, kept, for every case). With
  only that wait, the connecting case failed with the ticket's timeout
  and the other four passed (`evidence/ticket-442/fail-first.log.gz`).
  The fix: the connecting case holds `FIRST_READS`, the lists and the
  events stream. It then passed with the other four, 5 of 5
  (`after-fix.log.gz`). The test alone changed, so under decision 1126
  the tiers are the walk's file and unit. The integration twin
  (`test/integration/loading.test.ts`) holds every fetch, the events
  stream's too, and needed nothing.
- 2026-12-31: Done-when run. A repeat batch of 20 runs of
  `loading.walk.ts` under the package's test lock passed 20 of 20
  (`evidence/ticket-442/repeat/`). It was a scratch loop on the lock,
  since `--repeat` takes a whole tier. One full web tier
  (`--repeat web 1`) passed in 486 s (`web-tier.log.gz`), and the unit
  tier passed in 3 s. Closed.
