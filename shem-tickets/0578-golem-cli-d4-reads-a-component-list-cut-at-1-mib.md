---
id: 578
title: "Golem: CLI-D4 parsed a component list cut at 1 MiB by spawnSync's default buffer"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 489's take el2 (2027-01-01, the deploy part's control at
b81b4d393, under the suite lock), `scripts/cli-deploy.mjs` failed
CLI-D4 with `SyntaxError: Unterminated string in JSON at position
1048576`, at `currentDeployment` (line 72). That function reads
`golem component list -L --format json` through `spawnSync` with no
`maxBuffer`, whose default is 1 MiB (1,048,576 bytes), so a listing
larger than that is cut there and does not parse. `dplAgents` reads
`golem component get` the same way. The build in the same file
already sets `maxBuffer: 64 * 1024 * 1024`.

The same reader, with the same default buffer, is in
`scripts/deploys.mjs`: its three `golem component list -L --format
json` calls (lines 154, 618 and 754 at b7e4e0318) have no `maxBuffer`,
though that file's `npm run cards` call sets one. In ticket 598's
deploys part (2027-01-02, at ce9505e51, under the suite lock), DG8 and
the deploys part failed with `Unterminated string in JSON at position
1048576 (line 1 column 1048577)` right after v1 deployed (log
`agent-a19-logs/r598/g-deploys.log`, lines 9189 and 9200).

Log: `t126-logs/t489/el2/control-deploy-end-unwritten-on-rpc-failure.out`,
line 9263.

## Expected

The check reads the whole listing whatever its size, or fails saying
the listing was cut, never a JSON error at the buffer's end.

## Plan

- Give both `spawnSync` calls in `cli-deploy.mjs`, and the three in
  `deploys.mjs`, a `maxBuffer` as the build's, and fail loudly when
  `spawnSync` reports `ENOBUFS`.
- Fail-first: run CLI-D4 with the old buffer against a listing over
  1 MiB, then with the fix.

## Done when

- CLI-D4 and DG8 pass with a component listing over 1 MiB, checked
  live, and their fail-first is recorded.

## Log

- 2027-01-01: filed from ticket 489's take el2 (the deploy part's
  control failed, so that take gave no verdict for the element
  mutant).
- 2027-01-02: widened to `scripts/deploys.mjs`, whose three component
  listings are read the same way; DG8 failed on it in ticket 598's
  deploys part.
