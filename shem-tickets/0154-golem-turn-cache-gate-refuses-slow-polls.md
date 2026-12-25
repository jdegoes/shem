---
id: 154
title: "Golem: setup's turn-cache gate refuses `slowPolls`, the slow-poll list ticket 139 added, so setup fails on main"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: [774]
resolution: null
closed_by: null
---

## Problem

Golem's setup part fails on `origin/main` at one gate. Run as ticket
126's base comparison (02c5f7b6, the worktree `/Users/john/.tmp/t126-base2`),
`SHEM_GOLEM_PARTS=setup bash test.sh` exits 1, and the only check that
fails is:

```text
not ok - turn-cache rule: slowPolls (line 5646, host) is an instance's
  Map or Set, neither turn-scoped (turnScoped(TURN, …)) nor on the
  allow-list
```

(`/Users/john/.tmp/t126-logs/golem-base7.log`; ticket 126's branch,
merged with that main, fails the same way:
`/Users/john/.tmp/t126-logs/golem-mine7.log`.) Run alone,
`node scripts/turn-cache-check.mjs` in that tree prints the same line.

`slowPolls` came with ticket 139 (9fec3ccf, decision 774): the slow
polls a router heard, collected in `host`'s body
(`src/shem-golem.ts`, `const slowPolls: Array<...> = []`) and written
out after the call (`slowPolls.splice(0)`). `scripts/turn-cache-check.mjs`
holds that every Map, Set or `let` an instance keeps is turn-scoped or
on its allow-list with a reason, and `slowPolls` is neither. Main at
1816248a still has it so, and the allow-list does not name it.

Because setup fails, `scripts/per-part.mjs` stops there
(`setup failing: nothing after it can be trusted`), so no Golem part
runs on main through it. Ticket 126's comparison ran setup for the
record, then `golem build` and the shared part by hand
(`golem-matched2.sh` in that agent's scratchpad).

## Done when

- `slowPolls` is turn-scoped, or on the allow-list with its reason (it
  is traced only, `traced()`, and written out within the router's
  request), and the turn-cache rule passes on main.
- Golem's setup part passes on main.
