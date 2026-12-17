---
id: 84
title: "Golem's scripts/sender-replay.mjs is run by nothing"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [497]
resolution: null
closed_by: null
---

## Problem

`code/shem-golem/scripts/sender-replay.mjs` came from the sender-gates branch
and is not run by any suite. It checks a Reaper "forward" relay that no longer
exists after the relays' removal.

## Expected

Every check runs in `npm test` or `npm run properties`, and checks what the code
does.

## Plan

When the rotating sender (sender-gates) lands, rewrite the check against it and
wire it into the suite, or delete it if the rotating sender's own checks cover
it.

## Done when

- The script is run by a suite and checks current behaviour, or is removed
  with the reason recorded.
