---
id: 414
title: "Console tests: the web walks never run the console over the shop seed"
state: closed
kind: bug
area: [console, tests]
assignee: console-web-list
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

`test/fixture/console.ts`'s `startWebConsole` always passes
`--app APP`, the two-type test app (counter and cart), whatever the
`shem dev` it is given serves. So no web walk runs the console over the
shop seed (`SHOP_APP`), and the use cases' incident data is never
walked on the web.

The coordinator, driving ticket 200's list (main 580345bbc) in
Chromium, pointed the console at a shop `shem dev` with the fixture's
flags. The console showed counter and cart and "✗ no actor
"counter"", not the shop's order, payment, inventory and shipment.

## Expected

The web console fixture takes its app from the `shem dev` it is given:
a shop-seeded dev means `SHOP_APP`. At least one web walk runs over the
shop seed and checks the shop's types and counts in the list. Ticket
269's acceptance needs this.

## Plan

- Have the dev fixture record which app it serves, and have
  `startWebConsole` pass that app.
- Add a walk over the shop seed: the sidebar's four types and their
  counts, and the list's rows for one of them.

## Done when

- The walk over the shop seed passes and fails if the fixture passes
  the wrong app (planted).
- The console's `npm test` and `npm run properties` pass.

## Log

- 2026-12-31: filed from the coordinator's browser drive of ticket 200.
- 2026-12-31: fixed. `startWebConsole` passes `dev.app` (the dev fixture
  already recorded its module), else the test app for a stub.
  `test/system/web/shop.walk.ts` checks the sidebar's order, payment,
  inventory and shipment entries against `shem actors`' counts, and the
  order list's rows against the seed's orders. Its planted case gives a
  console the test app over the same dev and sees "no sidebar entry for
  order". With the shop listed, parity's swap plant took the first
  `table`, the Actors list kept hidden behind the tail; it now takes the
  table shown. Runs: `shop.walk.ts` 2 passed; the first `npm test`
  stopped at parity (that plant); then `npm test` exit 0 (all six
  tiers) and `npm run properties` exit 0 (all six tiers).
