---
id: 542
title: "Cloudflare: torn-stop's TS-CF1 gets no whole answer in 60 s under load"
state: closed
kind: bug
area: [provider-cloudflare, tests]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a19f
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

## Log

- 2027-01-01: closed (agent-a19f). What the check waited on: a fixed
  400 ms after posting the call, then the eviction. The check tears a
  caller whose run it heard from. Evicted before the caller had heard
  any element, the caller is not torn. It hears the run again, all
  20,000 elements at 2 ms each, which under load takes more than the
  answer's 60 s: the failure kept. TS-CF1 and TS-CF2 now evict once the
  caller has read its first element (`streamed`'s `heard`), so the
  check is judged by what the caller heard. Fail-first: with the first
  run's first element held back 3 s, the old check failed TS-CF1 (the
  caller heard the rerun's elements, not `{"interrupted":true}`), and
  the new one passed all four checks. The file passes through the
  runner. Its later fixed waits (9 s, 12 s) watch for something that
  must not happen, such as a further run beginning, and are left as
  they are.
