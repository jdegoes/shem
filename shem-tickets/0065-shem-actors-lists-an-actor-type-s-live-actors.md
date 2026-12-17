---
id: 65
title: "shem actors lists an actor type's live actors"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: fixed
closed_by: f6182a22
---

## Problem

`shem list` shows definitions only. There is no way to see which actors of a
type exist, though every workflow platform lists instances (`golem agent
list`, `temporal workflow list`, `restate invocations list`;
research/shem-cli-landscape.md, Patterns 2). Shem's provider interface offers
no enumeration of actor ids today, though the platforms do: Golem enumerates
agents (`workers/find`), Cloudflare a namespace's object ids (its REST List
Objects API), and Shem's SQLite store has `ids()`
(research/shem-provider-native-listing.md).

## Expected

`shem actors <actor> [--json] [--limit n] [--after cursor]` lists the live
actors of a type: each one's key, as Shem prints it, ready to pass to `call`
or `inspect`, with when it was created and last active where the provider
keeps or stores them (decision 496); paged, in a stable order. The actor's
mode is `inspect`'s (ticket 66), not the listing's: reading it means reading
every snapshot. A new route, `GET /<actor>`, serves it on every router (decision
495), behind the inspection gate of decision 496, defined below.

## Plan

- A provider capability `list(actorType, page)`: memory (its system's
  actors), SQLite (the store's `ids()`, keeping only `<actor>/<key>` entries,
  never `~timer/`, `~triggered/`, `~actor/` or `shem-init:` ones), Cluster
  (its SQLite store, shared by every runner, so any runner answers), Golem
  (REST `workers/find`, as scripts/update-agents.mjs uses it, filtered to the
  actor type's `Shem<D>` agents; this needs the host's `cleanup` URL and
  token), Cloudflare (below).
- Native first (decision 496): read what a platform already keeps, store
  only the gaps (research/shem-provider-native-listing.md).
- Cloudflare enumerates by its REST API, with no index: List Namespaces
  finds `SHEM`'s namespace id by class `ShemActor`; List Objects
  (`GET /accounts/{account_id}/workers/durable_objects/namespaces/{id}/
  objects`, paged by `cursor`, up to 10,000 a page) gives ids and
  `hasStoredData`, no names, and every kind of Shem object mixed. The
  Worker maps each id that `hasStoredData` to `<type>/<key>` by
  `idFromString(id)` and a read-only request for the name the object
  already stores (`storeName`), keeping only the type asked for. This needs
  an account id and an API token with a read-only Workers permission
  (`Workers Scripts Read` or `Workers Metadata Read-Only`), configured for
  the Worker (a secret) or the CLI, and documented, as Golem needs
  `cleanup`. Costs: one API request per page, one object request per
  object (which wakes it), within Cloudflare's general API limit of 1,200
  requests per five minutes per user, shared with deploys. A per-type
  index object is only an optimisation, added if measurements call for it.
  Unverified: whether objects never written are listed (`hasStoredData`
  suggests they can be), how fresh the listing is after a first write, and
  any rate limit beyond the general one.
- Times, native first (decision 496). Golem keeps `createdAt` (and a
  `CreatedAt` filter) and `status` in `workers/find`'s metadata; it has no
  last-active field, so `active` comes from Shem's snapshot (below), read
  only by `inspect`, or from the agent's last oplog entry. Memory and SQLite
  (and Cluster, whose snapshots are in Shem's SQLite store) keep none, so
  Shem stores `created` and `active` in the snapshot write that already
  happens: two columns on `shem_actors`, a field in memory, no extra write.
  Cloudflare stores them with the name the object already writes with each
  wire, so the same name read returns them. `turn` stays where it can be
  read without waking the actor.
- The inspection gate, for this route and tickets 66 to 69 (decision 496,
  research/shem-inspection-gate.md): decision 487 keeps routers from listing
  an application's API to anonymous callers, and live actors and their state
  are an application's data. So the inspection routes are off on a router
  unless it is given an `inspection` verifier: `Http.handler(...defs, {
  inspection })`, Cluster's `http: { port, host, inspection }`, and
  Cloudflare's and Golem's `host` (Cloudflare may take `(env) => Verifier`,
  so secrets are read per request; Golem reads it at request time, like
  `cleanup`). The gate is `Http.verified(inspection)` around the inspection
  `GET` routes only; call routes are untouched.
- `Http.bearer({ token })`, a new verifier: a constant-time check of
  `Authorization: Bearer <token>`, since a body HMAC of a `GET` is a
  replayable constant. Documented as the inspection verifier, used with
  `-H` and `--target`.
- A provider that cannot serve the route answers 501 with `Cache-Control:
  no-store` and `{"error", "unsupported", "instead"}` (fields pinned by
  ticket 79); `exitOf` maps 501 to a new exit 5, "not supported here", in
  process too (exit 5, decisions 496 and 501).

## Done when

- The provider property suite checks the listing on every provider (every
  actor created or called appears once, nothing else does, paging loses and
  repeats nothing); test/cli.ts checks the command, its refusals and exit
  codes.
- Documented in guides/cli.md and guides/http.md (the route, the gate,
  `Http.bearer`, exit 5), and in the guide's command-line section, with
  Cloudflare's account id and API token and Golem's need for `cleanup` in
  the Providers overview.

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
  `active` are read natively or stored (see Plan), on every provider but
  Golem's `active`, which the listing omits (no field; an oplog read per
  agent); `turn` where it can be read without waking the actor; `next` is
  `null` on the last page. Indented on a terminal, compact in a pipe
  (ruling D9).
- **Exit codes.** 0 listed (an empty list too); 2 a usage mistake (unknown
  actor, `fn/...`, bad `--limit` or cursor); 3 no application answered (Layer
  failed, `--url` unreachable, not Shem); 4 not authorized: the verifier
  refused (401) or inspection is off on that router (403); 5 not supported
  here: the provider cannot list (501), or a deployment's router answered
  the `GET` with a Shem 405 (exit 5, decisions 496 and 501).
- **Routes.** `GET /<actor>?limit=<n>&after=<cursor>` answers 200 with the
  `--json` document. Today every non-`POST` request is 405; `GET` becomes a
  second method, read only on the inspection routes of tickets 65 to 69, so
  `POST` routes and their order are unchanged. The gate (decision 496): a
  router without an `inspection` verifier answers every inspection `GET`
  with 403 `{"error":"inspection is not enabled on this server"}` (exit 4);
  with one, a request it refuses is 401 (exit 4). A router that cannot list
  answers 501, `Cache-Control: no-store`, with `{"error": ..., "unsupported":
  ..., "instead": ...}` (ticket 79), exit 5. A 405 is exit 5 only when it
  carries a Shem JSON body and answers a `GET` the CLI sent to an inspection
  route, with the message that the deployment may run an older Shem;
  otherwise 405 stays exit 1.

By provider:

| Provider | In process | `--url` and `serve` |
| --- | --- | --- |
| memory | only this command's: none | `serve --memory`: the server's |
| SQLite | the store's actors | the server's store |
| Cluster | (not in process) | any runner, from the shared store |
| Cloudflare | (not in process) | REST List Objects; 501 without token |
| Golem | (not in process) | `Shem<D>` agents; 501 without `cleanup` |

- In process on memory the list is always empty, and the command says so on
  stderr, as `create` does (`shem: note: this application is on
  ShemProvider.memory, ...`), pointing at `shem serve` (ticket 56).
- In process the module's Layer is built (as for every command), so a
  persistent store's pending work resumes while it runs; listing itself
  changes nothing.
- Cloudflare lists objects by id through its REST API and reads each one's
  stored name, so a listing wakes each object of the application (of every
  type); without an account id and API token, 501 naming them.
- Golem lists agents, not snapshots: an agent Golem made to address an id
  that was never created is deleted by Shem's `cleanup`, so it does not
  appear; one that did appear briefly is a documented race.

It refuses: `fn/<name>`, a missing `<actor>`, more than one positional,
`--limit` out of range, and (over `--url`) a router with inspection off.

Open questions:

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

  # a deployment whose module sets inspection: Http.bearer(...)
  shem actors counter --url https://app.example.com \
    -H "Authorization: Bearer $SHEM_INSPECT_TOKEN"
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
8. Listing creates and changes nothing: after it, every actor's snapshot
   is byte-for-byte as before (property suite). It wakes nothing, except
   on Cloudflare, where reading each object's stored name wakes it.
9. In process on `ShemProvider.memory`, the command prints nothing, exits 0,
   and prints the memory note on stderr.
10. Over `--url` to a router without an `inspection` verifier, `GET
    /counter` is 403 `{"error":"inspection is not enabled on this server"}`
    and the command exits 4; with a verifier that refuses the request, 401
    and exit 4; with one that accepts, 200 and the list. The same holds for
    `Http.handler(...defs, { inspection })`, Cluster's `http`, and
    Cloudflare's and Golem's `host`, and every `POST` route is unaffected by
    the verifier.
11. `Http.bearer({ token })` accepts `Authorization: Bearer <token>` and
    refuses a missing, malformed or different token (401), comparing in
    constant time; `-H "Authorization: Bearer ..."` and a `--target` with
    that header reach the route.
12. `GET` on any path that is not an inspection route answers 405 as today;
    every `POST` route answers exactly as before (the existing HTTP
    properties pass unchanged). A Shem 405 with a JSON body answering the
    CLI's `GET` to an inspection route exits 5, saying the deployment may run
    an older Shem; a 405 without a Shem body exits 1.
13. The provider property suite lists actors on memory, SQLite, Cluster,
    Cloudflare (Miniflare, or a real account if Miniflare lacks the REST
    listing) and Golem, each with the same keys for the same history, and
    `created` no later than `active`.
14. Cloudflare: with an account id and API token the route lists the
    type's actors only (no function, call or lease objects); without them,
    501 with `Cache-Control: no-store` and `error`, `unsupported` and
    `instead` naming them, exit 5.
15. Golem: with `cleanup` the route lists the type's agents; without it, 501
    naming `cleanup`, exit 5 (a documented limit); an id looked up but
    never created is never listed once its cleanup ran.
16. Unreachable `--url`, or a module whose Layer fails, exits 3.
17. `shem actors --help` prints the help above on stdout and exits 0; guides/
    cli.md, guides/http.md, the guide and the Providers overview document the
    command, the route, the gate, `Http.bearer`, exit 5 and each provider's
    behaviour.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: tightened from the research. Expected: mode moved to `inspect`,
  times only where kept (no store keeps them today), the route settled as `GET
  /<actor>`; Plan: store entries to skip, Golem's `cleanup` need, the gate for
  tickets 65 to 69.
- 2026-12-16: native-first listing and metadata (decision 496,
  research/shem-provider-native-listing.md); Cloudflare enumerates by its
  REST API.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-17: ticket 79 (shem output-schema) is in: add `actors`'s outputs to
  `OUTPUTS` in `code/shem/src/shem/cli/outputs.ts` in the same commit that
  adds the command (its stdout's Schema, `stdoutJson`, its stderr, a
  `passthrough` or `prompt` where it has one), documented in guides/cli.md's
  Output reference and copied to the website (`npm run output-schema` in
  shem-website). The tests enforce it: root.ts's `commandNames` does not
  compile without the entry, test/cli-output.ts (OUT1) fails on a command in
  the tree without one, and the checker every CLI capture runs
  (test/cli-capture.ts) fails on a line its entry does not describe. Use the
  shared `--json` flag (`(yield* root).json`; effect/cli refuses a command's
  own `--json` beside it) and `say(kind, text)` (errors.ts) for its own stderr
  lines. A refusal where the provider cannot serve the command writes
  `Unsupported` (`$defs`, exit 5) and its `Message` kind `unsupported`; ticket
  79's criterion 5 (the 501 and 403 refusals, validated) closes with these.
- 2026-12-17: the command must also add its line to Shem's skill,
  code/shem/skills/shem/SKILL.md (ticket 80), in the same commit:
  test/cli-skill.ts (SKILL2) fails when a command in the tree is not
  mentioned there as `shem <command>`, and SKILL3 runs every command line
  of its sh blocks against test/cli-app.ts with the exit code it states
  (exit 5's meaning joins the skill's exit codes with the first command
  that writes it).
- 2026-12-17: done on branch `cli-inspection`. Built:
  - The gate, shared by tickets 66 to 71: `internal/inspection.ts`
    (`inspectionPath`, `pageOf`, `pageFrom`, `actorsBody`, `notEnabled`,
    `unsupported`, `storeActors`; exported from `shem/provider`);
    `Http.handler(...defs, { inspection })`, the routes under
    `Http.verified(inspection)`, 403 without one, every other `GET` 405;
    `Http.bearer({ token })`; `Provider.list`; `exitOf` maps 501 to 5.
  - `shem actors` (`cli/actors.ts`), its outputs (`Actors`, `LiveActor`
    in `cli/outputs.ts`), and an `actors` tool in `shem mcp` (ticket 62).
  - `shem serve`: inspection open on loopback, `--no-inspect`, beyond
    loopback the module's verifier (`Cli.app`'s `inspection`); a front
    passes the mode to its versions (`SHEM_SERVE_INSPECTION`), `dev` too.
  - Memory and SQLite: `created` and `active` in the snapshot write they
    already make (two columns of `shem_actors`, migrated on open).
  - Cluster lists from the SQLite store every runner shares, not its
    message tables: the messages cannot enumerate actors that are idle
    (research/shem-provider-native-listing.md), and the store is what
    the Plan names; `http: { port, inspection }`.
  - Cloudflare: `host`'s `api` (`apiFromEnv`: `CLOUDFLARE_ACCOUNT_ID`,
    the secret `SHEM_CLOUDFLARE_API_TOKEN`) and `inspection` (a verifier
    or a function of `env`); List Namespaces by class, List Objects by
    cursor, each object's `/name` (name, created, active, turn, written
    with each turn). Checked on Miniflare with a stand-in for the API
    (test/ticket65-actors.mjs). Unverified on a real account:
    `hasStoredData` and freshness.
  - Golem: `host`'s `inspection` (a verifier, or a function read per
    request); the route lists the component's `Shem<D>` agents through
    the host API (`getAgents`), not REST, so no request leaves the
    agent; 501 without `cleanup`. Its check, scripts/actors.mjs (in
    test.sh after openapi), is written and not yet run.
- 2026-12-17: limits found, for John: Golem's `created` needs REST
  `workers/find` (`createdAt`), a `golemRest` call per listing, which
  the brief forbids without asking, so Golem lists no times (the host's
  `AgentMetadata` has no creation time); and an actor whose key exceeds
  Golem's agent-id length (kept as `h:` and a hash) is not listed, its
  key being only in its state. Both documented (Providers overview,
  guides/cli.md). Criterion 13's Golem and Cloudflare parts are their
  suites' checks, not the core property suite, which covers memory,
  SQLite and `GET /<actor>` through `Http.handler`.
- 2026-12-17: rebased onto main with ticket 80: `shem actors`'s line in
  the skill (section 4, against `shem serve`, run by SKILL3) and exit 5's
  meaning in its exit codes.
- 2026-12-17: the Golem run's `build-old` failed (TS2353 at src/main.ts
  29: the frozen earlier provider, scripts/old-revision, has no
  `inspection`). scripts/old-revision/apply.sh now strips `inspection`
  from src/main.ts's `host` (the only option or import this branch added
  to the app), failing loudly if its line is not there as written;
  test.sh saves and restores src/main.ts with the provider. Checked with
  no server: a copy of the app, apply.sh, `tsc --noEmit` and `golem
  build --force-build` pass, and a second apply.sh fails loudly.
- 2026-12-17: the hold on Golem's times is lifted (decision 502:
  listing agents is an admin API, used by the CLI, the inspection routes,
  deploy scripts and tests, never on a runtime path). Golem's `GET
  /<actor>` now lists from one `workers/find` listing per request through
  Golem's REST API (`cleanup`), paged by its cursor, 200 agents a page,
  at most 50 pages: a component with more agents answers 503 rather than
  a partial list (an adjustment: the spec names no bound). Each actor's
  `created` is Golem's `createdAt`; Golem keeps no last-active time, so
  `active` is omitted, as the Spec says. The fetch is a new function
  (`findAgents`) with no AbortSignal, not `golemRest`, whose fetch carries
  `AbortSignal.timeout`; `golemRest` is unchanged. The host's
  `getAgents` is no longer called anywhere. Without `cleanup` the answer
  is the 501 as before. scripts/actors.mjs checks the times
  (`golem-actors-times`); to run in a Golem slot.
- 2026-12-17: the first Golem run of the branch (b21da183) failed the
  gate checks (`golem-inspect-gate`, `golem-calls-gate` 200,
  `golem-events-unsupported` 501, `golem-history-route` 500, each where
  401 was expected). Root cause: the check scripts, not the router.
  Their `get = (path, auth = token)` sent the token when called as
  `get(path, undefined)`: a JavaScript default applies to an explicit
  `undefined`, so every "without credentials" request was
  authenticated. Golem's router did gate first (its 403 and 401 came
  before any route), but it read a verifier of no parameters
  (`() => Effect.succeed(false)`) as a function giving one, so such a
  verifier answered 500 (closed, not open). Fixed: the gate is one
  function in the core, `inspectionGate` and `inspectionVerifierOf`
  (internal/inspection.ts, exported from shem/provider), run by
  `Http.handler` and by Golem's `inspectionRoute` before anything of the
  route is read; a verifier of any arity is itself, a function of none
  gives one or none. test/inspection-gate.ts (GATE1 to GATE3) sends every
  route class (listing, inspect, calls, events, history), where it would
  answer 200, 400, 404 or 501, a request without credentials, with
  another token or scheme, or to a verifier that refuses, fails, dies or
  throws, on memory and SQLite: 401, or 403 without a verifier; and a
  mutant of Http.handler per class (the gate skipped for it) fails it.
  Golem's order is checked from the source (shem-golem
  scripts/inspection-gate.mjs, in test.sh's setup, with a mutant per
  class, one in `routed`, the refusal dropped and an open verifier).
  The cancels of tickets 70 and 71 are call routes (`POST`), not gated,
  as ticket 70's spec says. The scripts now call `anonymous(path)`,
  `withToken(path, t)` and `get(path)`, three functions
  (scripts/inspection-checks.mjs), and send each class's 200, 400 and
  404 requests without credentials too.
- 2026-12-17: the same run's CLI checks failed with
  `ERR_MODULE_NOT_FOUND @effect/platform-node-shared`: the scripts ran
  node_modules/shem's bin, Golem's installed copy of Shem, which has the
  library's dependencies only (shem-golem's lock has no CLI
  dependency). Every inspection script now runs the core's
  `../../shem/bin/shem.mjs`, as restart-actor.mjs does, through
  inspection-checks.mjs: every process spawned through the core's
  test/children.js (`runWithChildren`), killed at its timeout, every
  request bounded (90 s).
- 2026-12-17: the same run stopped scripts/actors.mjs as hung after
  `golem-actors-times`. It was not stuck: `golem-actors-paged` walked
  the whole counter type one actor a page, and each page is one
  `workers/find` listing of every counter (decision 502). The server's
  log shows 76 distinct `limit=1` pages in the 2 silent minutes (about
  1.6 s each, over 82 counters), so the walk would have needed more
  than the progress bound, and grows with the server's counters. Now it
  walks from the key before this run's three, one a page, three pages,
  checks each `next` is its page's last key, and a page of two after a
  cursor; at most 10 listings in all. calls.mjs had the same walk
  (`all("&state=all", 1)` over every call on the server, 90 s silent):
  it now pages within one counter's scope.
- 2026-12-17: no-credentials requests by construction. Every
  unauthenticated inspection request in the tests goes through a helper
  of its own, built with no headers and checked to carry no
  Authorization header before it is sent: core test/anon.ts
  (`anonRequest`, `getAnon`; cli-actors, -calls, -events, -history,
  -inspect, inspection-gate), Cluster's `reqAnon` (ticket65 to 69),
  Cloudflare's `getAnon` (ticket65 to 69, whose `get` now requires a
  token), Golem's `getAnon` (scripts/inspection-checks.mjs). No helper
  has a token as its default. Gate order per provider: Cluster's `http`
  hands every request it can parse to `Http.handler` (shem-cluster.ts,
  `listen` and the `front` Layer), and ticket65.ts now sends each route
  class a request without credentials on both runners (403, 401).
  Cloudflare's Worker routed `/call` itself before Http.handler, so a
  `GET /call` (the listing of a type named "call") answered 405, not
  401: `serve` now sends every GET to Http.handler and keeps only the
  other methods of `/call`; ticket65-actors.mjs sends every route class,
  `/call` among them, without credentials (401, 403 without a
  verifier). Its objects are reached only through the Worker.
