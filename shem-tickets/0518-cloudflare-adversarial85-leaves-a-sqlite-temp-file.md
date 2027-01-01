---
id: 518
title: "Cloudflare: adversarial85 left an SQLite temp file (etilqs_) in its TMPDIR once, under the suite's load"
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

In ticket 507's `npm test` (2027-01-01, width 28, load average 20 to 26),
`test/adversarial85.mjs` passed its one check (ADV85-CF1), but the
runner failed the file: "left 1 file in its TMPDIR or
SHEM_PROPERTY_SCRATCH (it must delete what it makes):
t/etilqs_6c2415949b213116". The kept output is in
`~/.shem-test-failures/test-2027-01-01T15-48-03-829Z-yf6Aji/adversarial85.mjs.log`.

`etilqs_` is the prefix SQLite gives its temporary files. ADV85-CF1
disposes a runtime while an alarm is cut off mid-send, then opens the
same storage in a second one. Inference, not verified: a workerd whose
runtime was disposed mid-write did not remove SQLite's temp file.

It passed twice through the runner on main's code, with no leftover.

## Not ticket 507's

Ticket 507 changed only what a function object does with a call over a
request (`fheard:`, `fnStart`). ADV85-CF1 makes no function call.

## Plan

- Find which process made the file: workerd's SQLite, or the test's own
  `node:sqlite` reads (`store-peek.mjs`).
- If it is a disposed runtime's, say whether the test or the harness
  should give each runtime a TMPDIR of its own and delete it after
  dispose, rather than leaving it for the runner's check.

## Log

- 2027-01-01: filed by agent a823 from ticket 507's landing run, at the
  coordinator's direction (a failure the change does not reach is
  named and ticketed).
