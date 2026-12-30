---
id: 331
title: "Console tests: the integration fixture, a throwaway shem dev SQLite app with the sample shop and its incident"
state: closed
kind: test
area: [console, tests]
assignee: console-infra
created: 2026-12-30
updated: 2026-12-30
decisions: [496, 736, 784, 915, 916, 926]
resolution: fixed
closed_by: null
---

## Problem

The integration tier (decision 915) runs the real Shem client, through the
console's core and, on the web, its backend, against a real `shem dev`
application on SQLite. Each test must start its own throwaway server (the
uniform npm test rule), seeded with the story the canon tells: the sample shop
and its incident (#270; `research/console-interaction-guide.md`, "The sample
application and its incident"). Nothing starts one for the console today.

## Expected

- `test/fixture/shem-dev.ts` in `code/shem-console`: starts `shem dev` on a
  fresh SQLite file in `os.tmpdir()` on a free port, waits until it answers,
  seeds it, hands the test its URL (and its token, on the gated variant), and
  stops it (by its own PID, descendants included) and removes the file when the
  test ends, pass or fail.
- **Two variants.** Open: bound to loopback, where `shem dev` serves inspection
  to anyone on the machine (decision 496). Gated (decision 916): `shem dev
  --host 0.0.0.0` with the test app's `inspection` verifier requiring a bearer
  token the fixture makes; the fixture checks that a request without the token
  is refused (403) before it hands the server to the test. Every test of the
  token (#189, #191, #192, #336) uses the gated variant.
- **Two seeds.** A two-type app for the first slice (#189), and the sample shop
  with its incident (#270), using only what Shem serves today; the copied canon
  laws (`test/fixture/canon/`) asserted after seeding. Neither needs #240 or
  #258; their data arrive as gains (#270).
- **The capability stub** (`test/fixture/capability-stub.ts`, decision 916): a
  recorded table of what a given Shem version or provider serves (routes,
  capabilities, version), served in front of the real app, so a test can show
  an older Shem or a provider-specific form (Golem, Cluster, Cloudflare) from
  the SQLite fixture. The real providers are tested in their own suites under
  `npm run properties`, each on its own throwaway server started through that
  provider package's harness; none uses an outside Golem server.
- The server's log kept on a failure and printed with the failing test.
- The same fixture serves the system tiers (#332, #333) and the acceptance
  tickets (#269, #380).

## Plan

- After #189 (whose first cut starts a two-type app) and #270 (the shop seed),
  both step 1 of the map's "Order to build"; it needs no capability ticket.
- Every UI ticket's integration tier uses it.
- It owns `test/integration/commands.test.ts`, the mock's `commands.mjs` (every
  printed command runs) as a test against this fixture; other tickets extend it
  with a named `describe` block (#267, #268, #352) (decision 916: one owner per
  file). This folds in the integration part of #268.
- Part of #187 (the umbrella).
- Guide sections: "The sample application and its incident"; "The fixture"
  (`research/console-interaction-guide.md`).

## Done when

- **Unit** (`test/unit/capability-stub.test.ts`): the stub's table for each
  recorded version and provider parses, and answers each route it lists as
  recorded and refuses the rest as that version would.
- **Integration** (`test/integration/fixture.test.ts`): two fixtures run side
  by side without sharing a port or a file; a failed test still stops its
  server and removes its file; the gated variant refuses a request without its
  token and accepts one with it; the shop seed's laws hold.
- **Integration** (`test/integration/commands.test.ts`): every command the core
  prints (copy as command, C37) runs against the fixture and does what its
  dialog said, with untrusted keys shell-quoted.
- **System** (`test/system/web/fixture.walk.ts`,
  `test/system/tui/fixture.frames.ts`): each host opens on the open variant and
  on the gated one, and on the stub playing an older Shem.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: built (decision 926). Unit:
  `test/unit/capability-stub.test.ts`. Integration:
  `test/integration/fixture.test.ts` (side by side, a planted failure
  that still stops its tree and removes its folder, the gated variant,
  the shop's laws) and `test/integration/commands.test.ts` (each screen's
  printed command run by a shell, with a quoted key). System:
  `test/system/web/fixture.walk.ts` and
  `test/system/tui/fixture.frames.ts` (open, gated, and the stub as a Shem
  without events). The shop seed is the fixture's own until #270 lands its
  sample app. A failing vitest test prints its server's log
  (`test/fixture/vitest-log.ts`). The walk found that the web palette's
  field never took the focus, and that is fixed.
