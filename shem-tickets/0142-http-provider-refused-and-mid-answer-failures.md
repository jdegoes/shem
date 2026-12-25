---
id: 142
title: "Http.provider dies raw on a refused connection and on a reset mid-answer"
state: open
kind: bug
area: [core, http]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: []
resolution: null
closed_by: null
---

## Problem

Found closing ticket 134 (decision 726), which covers only a connection
reset before any answer. Two other transport failures of
`Http.provider` (code/shem/src/shem/Http.ts) are still raw defects:

- A refused connection (`ECONNREFUSED`, the server not listening). The
  request provably never reached a server, so the law would be
  `Unavailable` with `NotStarted` (`ran: false`), not a `TypeError`.
  Not yet checked: whether undici can report `ECONNREFUSED` after a
  request was written (it should not).
- A reset while the answer's body is read (`post`'s stream, or an
  element frame cut). The request was had, and some of the answer may
  have been heard, so `Unconfirmed` (`ran: true`) is the likely law; an
  attach could be resent from the last element heard.

## Expected

Each ends `Unavailable` with the reason its evidence supports, the same
on every provider (decision 391), with a test that fails without the
fix and a mutant caught in its own words, as ticket 134's
test/ticket134-reset.ts does.
