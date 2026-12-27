---
id: 219
title: "Console web: the Calls screen and resend (C8)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [509, 714, 720, 780, 784, 817, 818]
resolution: null
closed_by: null
---

## Problem

Calls lists every call the provider keeps: kind, target, handle, idempotency
key, status, end and age; a call whose caller has gone is muted, "caller gone,
still running" (decision 509). It follows a stream, bulk-cancels, and resends an
`Unavailable` or `StoreRefused` call with its original key, one row or as a job
for the rows an outage left (decision 817), naming each receipt's outcome: it
attaches, hears the kept end, or runs (decision 818); on a held actor it is
queued; a late Resend past the window asks for the typed key; `NoSuchMethod` and
`ArgumentUndecodable` are left out with their reason.

## Expected

- The screen and its dialogs per G-UI §5.1 over `shem calls` (ticket 67) and
  `shem cancel` (ticket 70).

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #240 (a turn journal on `shem dev`).
- Gains with (works without, and adds what each brings when it lands): #208 (the
  dialog frame, confirmation, refusals, stale guard and copy as command), #222
  (the bulk dialog and creating a job), #251 (server-side queries over actors
  and calls).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  16, 41.
- Map items: C8 (`research/console-functionality.md`).
- Guide sections: "Calls (§5.1)"; "5.1 Calls (C8)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-28-invocations.png`,
  `web-53-calls.png`, `web-54-calls-attach.png`, `web-97-golem-calls-501.png`,
  `web-107-calls-resend-gone.png`, `web-162-calls-cancel-receipt.png`,
  `web-163-calls-interrupt-open.png`, `web-170-calls-after-cancel.png`,
  `web-171-calls-after-interrupt.png`, `web-190-calls-not-ran.png`, and 3 more
  in the map's trace for C8.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests for single and bulk resend, the late case and the held case.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
