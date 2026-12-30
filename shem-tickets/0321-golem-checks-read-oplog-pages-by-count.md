---
id: 321
title: "Golem: three checks read an agent's oplog by count and take a short page for the last"
state: open
kind: bug
area: [provider-golem]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-29
updated: 2026-12-29
decisions: []
resolution: null
closed_by: null
---

## Problem

Golem's REST oplog cuts a page by size as well as by count, so a page
shorter than its `count` is not always the last. Most checks read
every page by its cursor (`next.nextOplogIndex`). Some still step
`from += 100` and stop at the first page shorter than 100, so they can
miss entries past a page cut by size:

- `scripts/receipt-retention.mjs`, three readers (the looks, the count,
  and the started check);
- `scripts/deliver-stall.mjs`, two readers;
- `scripts/sender-replay.mjs`, one reader.

Ticket 287 found that DR-10's two readers in
`scripts/deletion-replay.mjs` had the same fault. It is the likely cause
of DR-10's failures in f146d and f318c: in both runs the server log
shows the touch run just after the hold (7 ms and 5 ms), and the check
never saw it. Ticket 287 fixed only those two readers (scope frozen).
A reader that misses entries can also make a check pass falsely: an
entry it asserts absent may only be unread.

## Expected

Every oplog reader in `code/shem-golem/scripts` reads by cursor, and a
static gate refuses a reader that steps by count or stops on a short
page.

## Plan

Read through 287's shared reader, `oplogEntries` in
`scripts/oplog-cursor.mjs` (offline check `oplog-cursor-check.mjs`,
mutant `count-paged`), in the files above: one function, not three
copies. This is next after 287, ahead of the stepped-sleeps ticket, and
for a reason: a short-page read can make these checks pass falsely,
because an entry they assert absent was only unread, which is worse
than a false failure (the coordinator, 2026-12-29). Add a static gate,
with a mutant that brings back `from += 100`, to the setup part of
`test.sh`.

## Done when

- No script reads an oplog by count, and the gate and its mutant pass
  offline.

## Log

- 2026-12-29: filed by ticket 287 with the list above.
