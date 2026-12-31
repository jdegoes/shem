---
id: 442
title: "Console web: the loading walk's \"◌ connecting\" wait timed out once under the full web tier"
state: open
kind: test
area: [console-web, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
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
