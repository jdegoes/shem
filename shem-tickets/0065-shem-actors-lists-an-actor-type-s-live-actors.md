---
id: 65
title: "shem actors lists an actor type's live actors"
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

`shem list` shows definitions only. There is no way to see which actors of a
type exist, though every workflow platform lists instances (`golem agent
list`, `temporal workflow list`, `restate invocations list`;
research/shem-cli-landscape.md, Patterns 2). No provider offers enumeration of
actor ids today.

## Expected

`shem actors <actor> [--json] [--limit n] [--after cursor]` lists the live
actors of a type: each one's key, as Shem prints it, ready to pass to `call`
or `inspect`, with when it was created and last active where the provider
keeps those times; paged, in a stable order. The actor's mode is
`inspect`'s (ticket 66), not the listing's: reading it means reading every
snapshot. A new route, `GET /<actor>`, serves it on every router (decision
495), behind the inspection gate settled below.

## Plan

- A provider capability `list(actorType, page)`: memory (its system's
  actors), SQLite (the store's `ids()`, keeping only `<actor>/<key>` entries,
  never `~timer/`, `~triggered/`, `~actor/` or `shem-init:` ones), Cluster
  (its SQLite store, shared by every runner, so any runner answers), Golem
  (REST `workers/find`, as scripts/update-agents.mjs uses it, filtered to the
  actor type's `Shem<D>` agents; this needs the host's `cleanup` URL and
  token), Cloudflare (Durable Objects cannot be enumerated: an index object
  per actor type, written when an actor is first stored and when it is
  removed).
- Cloudflare: the lean is the index, so the command means the same on every
  provider (code/AGENTS.md: differences are bugs); a documented limit only
  if its cost (one more write on each actor's first turn) is judged too high.
- None of the stores keeps a creation or last-active time today
  (`HostSnapshot` holds the tree, routes and turn). Either add them to what
  is stored (a store change, on every provider) or leave them out of the
  listing; `turn` (the snapshot's turn count) is kept everywhere and can
  stand in for activity.
- The inspection gate, for this route and tickets 66 to 69: decision 487
  keeps routers from listing an application's API to anonymous callers, and
  live actors and their state are an application's data. So the inspection
  routes are off on a router unless it is given a verifier
  (`Http.handler(..., { admin: verifier })`, name provisional; the same
  option on Cloudflare's and Golem's `host`). Settle with John.

## Done when

- The provider property suite checks the listing on every provider (every
  actor created or called appears once, nothing else does, paging loses and
  repeats nothing); test/cli.ts checks the command, its refusals and exit
  codes.
- Documented in guides/cli.md and guides/http.md (the route, the gate), and
  in the guide's command-line section, with Cloudflare's index (or limit)
  and Golem's need for `cleanup` in the Providers overview.

## Spec

`shem actors <actor>` lists the actors of one type that exist: created by
`create` (or `Actor.create`), or brought to life by a call to an `arg:` key,
and not removed. It changes nothing and creates nothing.

- **Argument.** `<actor>`, an actor type's name. With the module loaded, an
  unknown name is refused locally (exit 2) with the hint line `shem: the
  application has: counter, ticker; did you mean counter?`. Without it, the
  route's 404 `{"error":"no actor \"x\""}` says so (exit 2). `fn/<name>` is
  refused: functions have no instances (exit 2).
- **Options.** `--json`; `--limit <n>` (1 to 1000, default 100; anything else
  is a usage mistake, exit 2); `--after <cursor>`, the `next` a previous page
  printed (a cursor the server cannot read is 400, exit 2). Global `--app`,
  `--url`, `-H` as for every command.
- **Order.** Stable: by key, so a cursor is the last key printed and a page
  never repeats or skips an actor that existed throughout the listing. An
  actor created during a listing may or may not appear.
- **Output, text.** One key per line on stdout, exactly as Shem prints keys
  (`arg:{"start":0}`, `create:7d7e...`, `arg:` for a singleton). A key is
  canonical JSON after its prefix, so it never holds a newline. When more
  remain, one stderr line: `shem: more: --after <cursor>`. An empty type
  prints nothing.
- **Output, `--json`.** One document: `{"actor":"counter","actors":[{"key":
  "arg:{\"start\":0}","created":"2026-12-16T10:00:00.000Z","active":
  "2026-12-16T10:05:00.000Z","turn":12}],"next":null}`. `created` and
  `active` appear only where the provider keeps them (see Plan); `turn` where
  it can be read without waking the actor; `next` is `null` on the last page.
  Indented on a terminal, compact in a pipe (ruling D9).
- **Exit codes.** 0 listed (an empty list too); 2 a usage mistake (unknown
  actor, `fn/...`, bad `--limit` or cursor) or a provider that cannot list
  (501, below); 3 no application answered (Layer failed, `--url` unreachable,
  not Shem); 4 not authorized: the gate refused (401) or inspection is off on
  that router (403).
- **Routes.** `GET /<actor>?limit=<n>&after=<cursor>` answers 200 with the
  `--json` document. Today every non-`POST` request is 405; `GET` becomes a
  second method, read only on the inspection routes of tickets 65 to 69, so
  `POST` routes and their order are unchanged. The gate: a router without the
  admin option answers 403 `{"error":"inspection is not enabled on this
  server"}`; with it, a request its verifier refuses is 401. A router that
  cannot list answers 501 `{"error": ...}` naming why, which the command
  maps to exit 2 (a new row in the exit table: asked of a provider that
  cannot do it).

By provider:

| Provider | In process | `--url` and `serve` |
| --- | --- | --- |
| memory | only this command's: none | `serve --memory`: the server's |
| SQLite | the store's actors | the server's store |
| Cluster | (not in process) | any runner, from the shared store |
| Cloudflare | (not in process) | the index object; or 501, if a limit |
| Golem | (not in process) | `Shem<D>` agents; 501 without `cleanup` |

- In process on memory the list is always empty, and the command says so on
  stderr, as `create` does (`shem: note: this application is on
  ShemProvider.memory, ...`), pointing at `shem serve` (ticket 56).
- In process the module's Layer is built (as for every command), so a
  persistent store's pending work resumes while it runs; listing itself
  changes nothing.
- Golem lists agents, not snapshots: an agent Golem made to address an id
  that was never created is deleted by Shem's `cleanup`, so it does not
  appear; one that did appear briefly is a documented race.

It refuses: `fn/<name>`, a missing `<actor>`, more than one positional,
`--limit` out of range, and (over `--url`) a router with inspection off.

Open questions:

- The gate's form: an `admin` verifier option, or an explicit
  `inspection: true` for routers behind a private network; and whether
  `shem serve` (local) turns inspection on by default (lean: yes, it is
  local, ticket 56).
- Whether to keep creation and last-active times (a store change) or show
  only `turn`.
- Cloudflare: index (lean) or documented limit.
- Whether to filter, e.g. `--mode <name>` (needs every snapshot: lean no).

## Use cases

- A developer running `shem serve` creates a few counters from the shell and
  runs `shem actors counter --url http://localhost:8787` to find the key of
  the one they want to `inspect`.
- A CI job after an end-to-end run checks that cleanup worked: `shem actors
  session --json | jq '.actors | length'` must be 0.
- A coding agent debugging "which carts exist" lists `cart` with `--json`,
  then `inspect`s each key, paging with `next` until it is `null`.
- An operator of a Golem deployment counts actors per type before a deploy
  that moves agents (ticket 13), to estimate the move's length.

## Help sketch

```text
DESCRIPTION
  list the live actors of a type: their keys, in key order

USAGE
  shem actors [flags] <actor>

ARGUMENTS
  actor string    an actor type's name

FLAGS
  --limit n        at most n actors (1 to 1000, default 100)
  --after cursor   the page after this one (the "next" a page printed)
  --json           as JSON: keys, times where kept, and "next"

INHERITED FLAGS
  --app module                the application module
  --url base                  a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'  send a header with --url (repeatable)

EXAMPLES
  # the counters a local server holds
  shem actors counter --url http://localhost:8787
  arg:{"start":0}
  create:7d7e3fe3-...

  # as JSON, a page at a time
  shem actors counter --json --limit 1
  {"actor":"counter","actors":[{"key":"arg:{\"start\":0}",
   "turn":12}],"next":"arg:{\"start\":0}"}
  # (and on stderr, without --json:) shem: more: --after ...
```

## Acceptance criteria

1. Given an application on a persistent store where `counter` actors
   `arg:{"start":0}` and a created one exist, `shem actors counter` prints
   both keys, one per line, in key order, and exits 0.
2. Each printed key, passed to `shem call counter <key> next`, reaches that
   actor (it is spelled as Shem prints keys).
3. `shem actors counter` on a type with no actors prints nothing and exits
   0; with `--json` it prints `{"actor":"counter","actors":[],"next":null}`.
4. With more actors than `--limit`, the text form ends with `shem: more:
   --after <cursor>` on stderr; following `next` until `null` yields every
   actor exactly once.
5. `--limit 0`, `--limit 1001` and `--limit x` exit 2 with a `shem:` line;
   a cursor the server cannot read exits 2 (400).
6. `shem actors nosuch` exits 2: with the module, locally, with a "did you
   mean" hint; with `--url` and no module, with the route's 404 on stderr.
7. `shem actors fn/greet` exits 2, saying functions have no instances.
8. Listing creates, wakes and changes nothing: after it, every actor's
   snapshot is byte-for-byte as before (property suite).
9. In process on `ShemProvider.memory`, the command prints nothing, exits 0,
   and prints the memory note on stderr.
10. Over `--url` to a router without the admin option, `GET /counter` is 403
    and the command exits 4; with a verifier that refuses the request, 401
    and exit 4; with one that accepts, 200 and the list.
11. `GET` on any path that is not an inspection route answers 405 as today;
    every `POST` route answers exactly as before (the existing HTTP
    properties pass unchanged).
12. The provider property suite lists actors on memory, SQLite, Cluster,
    Cloudflare (Miniflare) and Golem, each with the same keys for the same
    history; or, where a documented limit is chosen, that router answers 501
    and the command exits 2 with the reason.
13. Golem: with `cleanup` the route lists the type's agents; without it, 501
    naming `cleanup`; an id looked up but never created is never listed once
    its cleanup ran.
14. Unreachable `--url`, or a module whose Layer fails, exits 3.
15. `shem actors --help` prints the help above on stdout and exits 0; guides/
    cli.md, guides/http.md, the guide and the Providers overview document the
    command, the route, the gate and each provider's behaviour.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: tightened from the research. Expected: mode moved to `inspect`,
  times only where kept (no store keeps them today), the route settled as `GET
  /<actor>`; Plan: store entries to skip, Golem's `cleanup` need, the gate for
  tickets 65 to 69.
