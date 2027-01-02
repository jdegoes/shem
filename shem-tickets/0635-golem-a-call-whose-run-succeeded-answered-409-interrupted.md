---
id: 635
title: "Golem: a pooled function call whose run succeeded answered its caller 409 interrupted (await-watch-reuse, call 36)"
state: open
kind: bug
area: [provider-golem]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 118 F4's retake (`f4-rr3`), await-watch-reuse failed:

> not ok - await-watch-reuse: 1 of 64 calls not answered 200 within
> 41000 ms: 36: 409 {"interrupted":true}

Golem's log shows that call 36's run ran and succeeded (ticket 633's
log has the detail). The run was `fa40900e` on `ShemFunction("w-3-6-4")`.
It claimed its worker slot at 09:47:01, did the call's `add` at
09:47:12.98, napped until 09:47:26 under load, sent `letGo` to
`ShemInbox("pool-3-6")` at 09:47:26.8, and had its success stored at
09:47:27.15. It made no `lease` read, and Golem logs no interrupt in
that window. The caller still heard 409 `{"interrupted":true}`. That
is a wrong end for a call that ran, whatever the law allows. It is not
ticket 616's path, where a lease read is followed by the run ending.

## Plan

1. Read the router's trace records for call 36 in the kept log (the
   test app traces each request's steps). If they are not there, say
   what is missing.
2. Find which step of the router decided "interrupted", and force that
   order.
3. Fix it, with a mutant that the forced order catches.

Queued after ticket 633. F4 names it as known until then.

## Evidence

- `code/shem-golem/evidence/ticket-633/f4-rr3-latency.out.gz` and
  `f4-rr3-latency-server.log.gz` (the same run).

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e, at the coordinator's
  word, from ticket 633's reading of the kept log.
