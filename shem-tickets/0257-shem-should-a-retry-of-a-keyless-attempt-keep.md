---
id: 257
title: "Shem: should a retry of a keyless attempt keep its requests by key? (S16)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [509, 714, 720, 780, 784, 818, 822, 915, 916]
resolution: null
closed_by: null
---

## Problem

S16 is answered for a key the caller gives (decisions 714, 720, 780) and open
for an invocation that was not given one: its requests derive from a key it ran
under but was not given, which decision 720 keeps from being one call per key,
so a retry sends them again. The console guards it with a typed key meanwhile
(decision 822, which amends 818).

## Expected

- John decides: S4 keeps the first run's requests by key for that case, or the
  console keeps its guard.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build" (with S4, #245, which it does not block).
- Unblocks (needed by, or a gain for): #209, and on the terminal #353.
- Map items: S16 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- The decision is logged; S4, the Retry dialog and its guard follow it.
- Its tests extend #245's files with a named "keyless attempt" section, not
  files of their own:
  - **unit**: the keyless attempt's law in `code/shem/test/retry-attempt.ts`;
  - **integration**: the same in `code/shem/test/cli-retry.ts` on a real `shem
    dev` SQLite app and in each provider's `retry-attempt` test;
  - **property**: the keyless classes of
    `code/shem/test/properties/retry-attempt.ts`.
- If the console keeps its guard, the Retry dialog's tests (#209 on the web,
  #353 in the terminal) assert the typed key.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("keyless attempt (#257)")` block in #209's
  `code/shem-console/test/system/web/retry.walk.ts` (Playwright over `shem
  console --web`) and in #353's
  `code/shem-console/test/system/tui/retry.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John's decision (the map's S16).
