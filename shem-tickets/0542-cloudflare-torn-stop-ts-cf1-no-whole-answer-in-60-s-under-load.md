---
id: 542
title: "Cloudflare: torn-stop's TS-CF1 gets no whole answer in 60 s under load"
state: open
kind: bug
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In a Cloudflare `npm test` run for ticket 511 rebased, TS-CF1 in
`test/torn-stop.mjs` failed. Other agents' core and Cluster suites
were running on the machine at the time:

```text
not ok - TS-CF1 a caller torn (the run it heard from lost to an
  eviction, the call run again) whose stops the object refuses for 4 s,
  ...
  AssertionError [ERR_ASSERTION]: The input did not match the regular
  expression /\{"interrupted":true\}\n$/. Input:
  'no whole answer in 60 s'
```

The kept output is in
`/Users/john/.shem-test-failures/test-2027-01-01T17-18-33-427Z-KwF4dQ/torn-stop.mjs.log`.
One run of the file on its own afterwards passed all four checks, on
the same tree, and it passed in the whole suite on the branch before
the rebase.

## Expected

The check judges the stop by its progress, or fails saying where the
stop stalled. A wall bound of 60 s should not decide it.

## Plan

- Read which step the 60 s went to: the refused stops (4 s), the
  eviction, or the call run again.
- Ticket 511 does not reach this. See ticket 541's note.
