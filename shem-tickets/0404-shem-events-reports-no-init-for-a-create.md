---
id: 404
title: "`shem events` reports no `init` for an actor created over HTTP"
state: closed
kind: bug
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, console, docs]
assignee: agent (branch shem-404)
created: 2026-12-30
updated: 2026-12-31
decisions: [949, 1000]
resolution: fixed
closed_by: null
---

## Problem

Found while building ticket 275 (live data). Over #331's throwaway
`shem dev` (SQLite), a client followed the unscoped events stream
(`GET /?events`) while `shem create counter start:=7` ran beside it.
The create answered `{"key":"create:..."}`, and in the 2 s that
followed the stream sent no line at all. A `shem call` on another
counter right after sent its `invoke` and `end` lines on the same
stream at once. Not yet checked: whether the new actor's `init` comes
with its first call instead, and what the other providers send.

Ticket 68 says the local system reports `init`. The console leans on
it twice: the Actors list's "N new" arrivals (`arrivals` in
`src/core/actor-list.ts`) and the live counts of the sidebar, the
header and Checks (`created` in `src/core/live.ts`). Both hear only
`init` wires. So an actor created from outside the console (the CLI,
another console, an actor) shows only on the next read, or when R reads
again. A create made through the console invalidates the counts itself.

## Expected

- A create puts an `init` line on the events stream as it lands, or
  the guide and the HTTP page say which event marks a new actor.
- The console's arrivals and counts then follow a create made
  elsewhere with no change on their side.

## Plan

- Reproduce with a test in `code/shem` first: follow `GET /?events`,
  create over HTTP, and expect the `init` line.
- Then make it true on every provider that serves events, or document
  the event that does mark a new actor.

## Done when

- A Shem test shows a create's `init` on the events stream on each
  provider that serves events.
- `code/shem-console`'s live-data system walks (on web and on TUI)
  see a CLI create in the counts without pressing R.

## By provider

| Provider | Serves events | A create's `init` | Gap |
| --- | --- | --- | --- |
| memory | yes | one (fixed) | none |
| SQLite | yes | one (fixed) | none |
| Cluster | no (501) | no stream | #262 |
| Cloudflare | log lines | one (already) | none |
| Golem | one agent's oplog | in the oplog | #265 |

Checked by: memory, `code/shem/test/ticket404-init.ts` T404-1; SQLite,
T404-2 (in process), T404-3 (`shem dev`, a create over HTTP) and T404-4
(`shem dev`, `shem create`); Cloudflare on Miniflare,
`code/shem-cloudflare/test/ticket68-events.mjs` T404-CF1 (the objects'
`shem-event` log lines, which `--wrangler` reads); Golem,
`code/shem-golem/scripts/create-init.mjs` (the created agent's oplog,
mapped as `--golem` maps it). Cluster's `GET /?events` is 501, so there
is no line to carry an `init` until ticket 262. On Golem no live follow
can see a create (`--golem` starts at the oplog's end, and a created key
is new) until ticket 265's stream across actors.

## Log

- 2026-12-31: cause. `LocalSystem.create` (`internal/local.ts`), the
  path of every creation that is not an actor's (Effect code's
  `Actor.create`, `POST /<actor>`, so `shem create`), records the
  creation and starts the actor directly, with no `init` wire; only
  `deliverToActor`, which an actor's creation goes through, reported
  `init` to the observer behind `ShemProvider.events`. So memory and
  SQLite, the providers that serve events, showed an actor created by
  an actor and not one created from outside.
- 2026-12-31: fix. `create` reports `init` once the creation is
  recorded, before the actor starts, as `deliverToActor` does; an
  actor's creation still reports one (no double). Decision 1000.
- 2026-12-31: tests, each failing before the fix (the `shem create`
  one run with T404-3 skipped, as each stops the file): T404-1 memory
  and T404-2 SQLite in process (one `init` for a creation from Effect
  code and one for an actor's); T404-3 and T404-4 over a throwaway
  `shem dev` on SQLite following `GET /?events`, a create over HTTP and
  one through `shem create`, each its key's `init` within 10 s. dev
  watches an empty folder of its own: its default, the package folder,
  reloaded on the test's own store writes and cut the stream.
- 2026-12-31: other providers. Cloudflare's objects already logged an
  `init` for a create (it is a delivered `init` wire there): T404-CF1
  checks it beside memory's. Golem's create sends an `init` wire to the
  actor's agent, so its oplog holds it: `scripts/create-init.mjs`, in
  test.sh's shared part, run alone through `scripts/golem-server.mjs
  --deploy` and `scripts/progress.mjs` on a throwaway server (1 ok, 0
  not ok), its server log kept as
  `code/shem-golem/evidence/create-init/server-1798687761.log.gz`. But
  `--golem` follows one agent from the oplog's end when it begins, and
  a created key is new, so no live follow sees a create on Golem: that
  is ticket 265's stream across actors. Cluster has no stream (ticket
  262). Those two, and 264, now say in their Log that their stream
  must carry it.
- 2026-12-31: the contract, in the guide's and the HTTP page's events
  sections: `init` marks a new actor, one per creation, whoever creates
  it; an argument actor (`arg:...`) is not created, so its first line is
  the first wire delivered to it, and the console's arrivals, which hear
  only `init`, do not count it.
- 2026-12-31: the console's stopgaps, with ticket 275 on main: the R
  presses after a CLI create are gone from
  `test/system/web/core-live-data.walk.ts` and
  `test/system/tui/core-live-data.frames.ts`, whose counts now move with
  no R, and the three todos are checks: the walks' and
  `test/integration/live-data.test.ts`'s "a create made outside the
  console arrives live" (the counts, and the list's N new with its
  cursor held). The integration check fails on a Shem without the fix
  (the list's N new never comes).
- 2026-12-31: evidence, on e233ea872 (main with 404). Golem: a second
  run of `scripts/create-init.mjs` through `scripts/golem-server.mjs
  --deploy` and `scripts/progress.mjs` on a throwaway server, unlocked,
  its exit code captured directly: exit 0, "summary: 1 ok, 0 not ok, 0
  skipped" (`code/shem-golem/evidence/create-init/run-1798692222.txt`,
  its log `server-1798692222.log.gz`). The first run's 1 ok, under
  nohup, had no exit code. Shem: the full `npm test` at nice 18, with
  shem-cluster installed: exit 0, all 1379 passed across 248 files (1
  known bug marked TODO, ticket 115), cli-restart and ticket404-init
  among them. The first run's exit 1 was three files that needed
  shem-cluster's dependencies and cli-restart under load.
- 2026-12-31: the record of two runs, from the audit of closed console
  tickets. Cloudflare's T404-CF1 ran in `code/shem-cloudflare`'s `npm
  test` on the fix's tree: exit 0, 382 passed (the agent's report). The
  console's live-data walks, which now see a CLI create without
  pressing R, ran in the console's `npm test` on e233ea872, the merge
  that landed this ticket: every tier passed, with `code/shem` rebuilt
  first (the lead's verify run).
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket in it;
  the website's `npm test` passed on main at 683993d8d (42 pages and llms.txt, 0
  broken links), so this ticket's docs build and link.
