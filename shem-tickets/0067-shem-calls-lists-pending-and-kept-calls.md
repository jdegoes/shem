---
id: 67
title: "shem calls lists pending and kept calls"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: agent (ticket 67)
created: 2026-12-16
updated: 2026-12-24
decisions: [495, 496, 501]
resolution: fixed
closed_by: 6810ff9d
---

## Problem

Nothing answers "did my trigger run" or "when will this `--at` fire":
submitted receipts, triggered calls and timers are kept by the provider and
invisible (the CLI QA of 2026-12-16). Restate and DBOS list invocations
(research/shem-cli-landscape.md). Ticket 32 notes receipts are kept for ever.

## Expected

`shem calls [<actor> [<key>]] [--json]` lists the calls a provider keeps for
later: submitted invocations (receipt, method, running or how it ended),
triggered calls not yet applied, and timed calls with their due time; for
one actor also the invocations it is serving now. Filters by state and kind,
paged as ticket 65. A route serves it on every router, behind ticket 65's
inspection gate (decision 496). Idempotency keys and start and end times
appear on every provider: read where the platform keeps them, stored by
Shem where it does not (decision 496).

## Plan

- A provider capability over what each keeps, native first (decision 496,
  research/shem-provider-native-listing.md): read what the platform keeps,
  store only the gaps.
  - Memory and SQLite: the system's client records (`saveClients`: actor,
    method, outcome), the `~triggered/` and `~timer/` entries, and function
    `triggerAt`s kept by `triggerFunction`. They keep no submission time
    and no idempotency key (the key is in the kept `invoke` wire only until
    delivered), so Shem stores both in each client record, in the write
    that already happens.
  - Cluster: read pending and timed calls natively from Effect Cluster's
    `cluster_messages` (`processed = 0` rows of entity type `Shem/D`;
    timed ones have `deliver_at`; each row's Snowflake id gives its
    submission time; `message_id` is the request's primary key, Shem's id
    for the wire, from which the idempotency key derives: inference),
    through one adapter module pinned to effect's version (the schema is
    `@stability unstable`), as the provider already does for
    `anyUnprocessed`; not mirrored. Receipts from Shem's records in its
    store, as SQLite.
  - Cloudflare: per object (a receipt's record and the timers' due wires in
    the actor's object, a function's `triggerAt` in its function object),
    and application-wide by ticket 65's REST listing (List Objects, then a
    read-only request per object), with the same account id and API token.
  - Golem: receipts as inbox agents (listed by `workers/find`, given
    `cleanup`); queued calls and their idempotency keys from each agent's
    oplog (`PendingAgentInvocation` entries) and `pendingInvocationCount`.
    Golem's API lists no scheduled invocations (checked on its REST and CLI
    pages), but an actor's timers are in its own snapshot (`timers`), so
    they are listed by reading it; Shem stores only functions' scheduled
    calls (`triggerAt`), for example in the scheduling worker's state or a
    per-function registry agent.
- Coordinate with ticket 32 (how long receipts are kept) so the listing and
  the retention agree: an ended receipt is listed for as long as it can be
  attached, never longer. Ticket 71 adds timer ids, which this listing then
  shows.

## Done when

- The provider property suite checks, on every provider, that every call
  submitted, triggered or timed is listed while kept, with the status the
  interpreter predicts, and that listing changes nothing; test/cli.ts checks
  the command, its filters, refusals and exit codes.
- Documented in guides/cli.md, guides/http.md, the guide, and each
  provider's limits in the Providers overview.

## Spec

`shem calls` answers "what is waiting, and what became of it": the calls a
provider keeps beyond the request that made them. It is read-only.

- **Scope.** No argument: the whole application. `<actor>`: calls to actors
  of that type. `<actor> <key>`: calls to that actor (the key in ruling D3's
  forms), and the invocations it is serving now (kind `open`, as `inspect`
  shows them). `fn/<name>`: kept calls of that function.
- **Kinds.** `submitted` (a receipt: `submit`, `POST .../receipts`),
  `triggered` (`trigger`, `Prefer: respond-async`, kept until applied),
  `timed` (`trigger --at`, `Trigger-At`, `triggerAt`, kept until it has run),
  `open` (one actor only). A triggered or timed call leaves the listing once
  applied (the provider no longer keeps it); a submitted one stays, ended,
  for as long as it can be attached (ticket 32).
- **Options.** `--state pending|ended|all` (default `pending`: not yet
  ended; `ended` shows only receipts); `--kind <k>` (repeatable); `--limit`,
  `--after` and `--json` as `shem actors`. Global `--app`, `--url`, `-H`.
- **Order.** Timed calls by due time, then the rest by handle; stable, so
  paging repeats and skips nothing kept throughout.
- **Output, text.** One line per call: kind, status or due time, target,
  handle:

  ```text
  timed      2026-12-24T09:00:00.000Z  counter arg:{"start":0} add
  submitted  running   counter create:7d7e... next  c-8a2e...
  submitted  error     counter create:7d7e... fail  c-91be...
  triggered  pending   fn/remind
  ```

- **Output, `--json`.** `{"calls":[...],"next":null}`, each call
  `{"kind":"submitted","target":{"actor":"counter","key":"create:7d7e...",
  "method":"next"},"handle":"c-8a2e...","status":"running","receipt":
  {...}}`; a function's target is `{"fn":"remind"}`; `timed` adds `at`;
  an ended receipt adds `end`, its tag (`result`, `error`, `interrupted`,
  `defect`), not its value (`shem attach` reads that); `receipt` is the
  receipt as `submit` printed it, so `jq -c '.calls[0].receipt' | shem
  attach @-` works; `idempotencyKey`, `submitted` and `ended` (times),
  read natively or stored on every provider (decision 496); `id` once
  ticket 71 gives timers ids.
- **Exit codes.** 0 listed (empty too); 2 a usage mistake: unknown actor
  or function, a key that does not decode, `--state` or `--kind` not in the
  lists, bad `--limit` or cursor; 3 no application answered; 4 the
  `inspection` verifier refused (401) or inspection is off (403); 5 not
  supported here: a provider that cannot list that scope (501 with
  `error`, `unsupported` and `instead`, as ticket 65), or a Shem 405 from
  an older router (exit 5, decisions 496 and 501).
- **Route.** `GET /?calls` with query parameters `actor`, `key`, `fn`,
  `state`, `kind` (repeatable), `limit`, `after`, answering 200 with the
  `--json` document. The root carries the application-wide views (this and
  ticket 68's events) because no actor's name is empty, so it meets no
  `GET /<actor>` route (spelling to settle with tickets 65, 66, 68, 69).

By provider:

| Provider | Kept, and listed | Limits |
| --- | --- | --- |
| memory | client records, triggered and timer entries | in process: none |
| SQLite | the same, in the store | timers fire only while it runs |
| Cluster | `cluster_messages`; Shem's records | ended: per ticket 32 |
| Cloudflare | per object; whole app by REST | needs the API token |
| Golem | inbox agents, oplog, timers, `triggerAt`s | needs `cleanup` |

- In process on memory nothing outlives the command, so the listing is
  empty, with the memory note on stderr pointing at `shem serve`.
- In process on SQLite the Layer's start resumes the store's due work before
  the listing is read (as for `inspect`), so a timer already due may have
  run and left the list; said on stderr when it happens.
- `--url` and `serve` list the server's provider; a deployment's timers fire
  on their own, so the list moves while it is read: paging is stable only for
  what stays kept.

It refuses: `fn/<name> <key>` (a function has no key), `--state ended` with
`--kind timed` or `triggered` (they leave the listing once applied: exit 2,
saying so), and a scope the provider cannot list (501, exit 5).

Open questions:

- A `--idempotency-key <k>` filter, now that every provider has the key
  (natively or stored, decision 496), so "did my call with key k run" is
  answered by key: lean yes.
- Whether `open` should be listed application-wide (it needs every
  snapshot read: lean no, one actor only).

## Use cases

- A developer who ran `shem trigger fn/remind --at ...` checks the reminder
  is kept and when: `shem calls fn/remind --url http://localhost:8787`.
- A coding agent that lost a receipt finds it: `shem calls counter
  create:7d7e... --kind submitted --json`, then pipes its `receipt` to `shem
  attach @-`.
- A CI job asserts that a test left nothing behind: `shem calls --json |
  jq '.calls | length'` is 0 after the suite.
- An operator investigating a stuck workflow sees an actor's `open`
  invocations and the timed retry due in five minutes.
- After a restart, a developer checks that the calls the old process kept
  are still pending, to confirm durability by hand.

## Help sketch

```text
DESCRIPTION
  list the calls a provider keeps: submitted (receipts), triggered and
  timed calls; for one actor, the invocations it is serving

USAGE
  shem calls [flags] [<actor> [<key>] | fn/<name>]

ARGUMENTS
  actor string   an actor type, or fn/<name> (optional)
  key string     an actor's key: JSON, null, arg:... create:...

FLAGS
  --state s        pending (default), ended or all
  --kind k         submitted, triggered, timed or open (repeatable)
  --limit n        at most n calls (1 to 1000, default 100)
  --after cursor   the page after this one
  --json           as JSON, with each receipt, ready for attach

INHERITED FLAGS
  --app module                the application module
  --url base                  a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'  send a header with --url (repeatable)

EXAMPLES
  # what is waiting on a local server
  shem calls --url http://localhost:8787
  timed      2026-12-24T09:00:00.000Z  fn/remind
  submitted  running  counter create:7d7e... next  c-8a2e...

  # wait for the first running receipt of a counter
  shem calls counter --kind submitted --json \
    | jq -c '.calls[0].receipt' | shem attach @-
```

## Acceptance criteria

1. Given a persistent application where a call was submitted, a call
   triggered for a time an hour ahead, and a function triggered `--at`, `shem
   calls` lists all three with kinds `submitted`, `timed`, `timed`, and exits
   0.
2. Once the submitted call ends, it is absent from the default (`pending`)
   listing and present under `--state ended` with its end's tag; while it
   can be attached it stays listed, and not after (ticket 32's retention).
3. Once a timed or triggered call has run, it is no longer listed.
4. `<actor>`, `<actor> <key>` and `fn/<name>` narrow the listing to calls
   to that type, actor or function; `<actor> <key>` adds the actor's `open`
   invocations.
5. The `receipt` of a listed submitted call, piped to `shem attach @-`,
   attaches to that call.
6. `--kind` and `--state` filter as documented; an unknown value, `--state
   ended --kind timed`, `fn/x <key>`, an unknown actor or function, and a key
   that does not decode each exit 2 with a `shem:` line or the router's
   error.
7. Paging with `--limit` and `next` lists each call kept throughout exactly
   once.
8. Listing changes nothing: no call runs, is applied or is removed because
   it was listed (property suite).
9. Over `--url`, the route is 403 `{"error":"inspection is not enabled on
   this server"}` (exit 4) without an `inspection` verifier, 401 (exit 4)
   when its verifier refuses, 200 when it accepts.
10. In process on memory the listing is empty, with the memory note on
    stderr.
11. The same history gives the same listing on memory (via `serve`), SQLite,
    Cluster, Cloudflare (Miniflare, per actor and application-wide by the
    REST listing) and Golem (receipts, queued calls, actor timers and
    functions' stored `triggerAt`s); each limit (Cloudflare without its API
    token, Golem without `cleanup`) answers 501 with `Cache-Control:
    no-store`, `error`, `unsupported` and `instead`, and exits 5.
12. Unreachable `--url`, or a Layer that fails, exits 3.
13. `shem calls --help` prints the help on stdout and exits 0; guides/cli.md,
    guides/http.md, the guide and the Providers overview document it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: tightened from the research. Expected: `fn/<name>` scope, `open`
  for one actor only, keys and times only where kept; Plan: what each provider
  keeps today, the missing times and keys, ticket 71's ids.
- 2026-12-16: native-first listing and metadata (decision 496,
  research/shem-provider-native-listing.md); Cloudflare enumerates by its
  REST API.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-16: ticket 72 (`shem restart`) waits on this ticket's store
  queries for its `kept` counts (unfinished requests, triggers, timers
  and function calls the new application found); until then
  `restart`'s answer omits `kept` (its criterion 5).
- 2026-12-17: ticket 79 (shem output-schema) is in: add `calls`'s outputs to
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
- 2026-12-17: built on branch cli-inspection, all but Golem's listing.
  `GET /?calls` (internal/inspection.ts's `callsOf`, `callPageFrom`,
  `openCalls`; Http.ts's `listCalls`) behind ticket 65's gate, over a new
  optional `Provider.calls(scope)` that returns every kept call; the router
  filters, adds `open` for one actor, orders (timed by due time, then by
  handle; cursor `0:<at>|<handle>` or `1:<handle>|<kind>`) and pages.
  `shem calls` (cli/calls.ts), its `OUTPUTS` entry (`Calls`, `KeptCall`),
  the MCP `calls` tool, the skill's line, the guide, guides/cli.md,
  guides/http.md and the Providers pages. Memory and SQLite list their
  client records (which now keep each receipt's idempotency key and its
  submission and end times, in the write they already made), triggered
  requests and timers. Cluster reads its receipts' records (the key now
  stored with them) and, natively, `cluster_messages` (unprocessed
  requests, their submission time from the snowflake id). Cloudflare
  answers one actor from its object (`/calls`) with no API, anything wider
  over every object the account REST API lists, else 501.
- 2026-12-17: open questions answered as leaned. An `--idempotency-key`
  filter (`idempotency-key=` on the route; the MCP tool's
  `idempotencyKey`): yes. `open` application-wide: no; `--kind open`
  without a key is 400 (exit 2). Adjustments: `--state ended` with any
  kind but `submitted` is 400 (only receipts end); a `key` that is not
  `arg:` or `create:` is 400; `end` is the end's tag only (`result`,
  `error`, `interrupted`, `defect`), its value read by attaching.
- 2026-12-17: Golem's path is held on John's ruling on listing Golem
  agents (`getAgents`, REST `workers/find`, `golem agent list`): its
  router answers `GET /?calls` 501 (`unsupported: "calls"`, `instead`
  naming `shem inspect` and the oplog), exit 5, behind the gate. Checked
  statically (tsc); scripts/calls.mjs (golem-calls-unsupported, -gate,
  -cli) is wired into test.sh and not yet run on Golem. Criterion 11's
  Golem part is all that remains.
- 2026-12-17: tests. test/cli-calls.ts (CALLS1 to 7, 9 to 14; criterion 8
  by the property suite); test/cli-mcp.ts MCP12; the provider properties
  (memory, SQLite with restarts, `GET /?calls` through `Http.handler`:
  timed calls listed with due time and key, receipts ended, paging once
  each, listing twice the same and no store row changed); shem-cluster
  test/ticket67.ts (T67-CL1); shem-cloudflare test/ticket67-calls.mjs
  (T67-CF1 to 4, Miniflare, per actor without the API and application-wide
  through the REST stand-in).
- 2026-12-17: ticket 72's criterion 5 is in: `shem restart`'s answer
  carries `kept`, `{requests, triggers, timers, functionCalls}`, counted by
  the provider as it resumes (CALLS14).
- 2026-12-17: the hold is lifted (decision 502). Golem's `GET /?calls`
  is implemented, behind the gate: one `workers/find` listing (as ticket
  65's, bounded, never aborted, 503 past the bound) of the router
  component's inbox agents, keeping the receipts (`rc-` handles), each
  looked at read-only (`attach` with no router: no watcher, no element;
  running, or ended with its end's tag; `submitted` the inbox's
  `createdAt`), and of its `ShemTimer` agents, each asked a new read-only
  `look` (a new method on the agent ticket 71 added), those not fired
  nor cancelled listed `timed` with their due time, idempotency key and
  timer reference; for one actor, `open` from its agent's `inspect`, once
  Golem's metadata says it is there. Only agents the listing found are
  asked, plain clients (decision 503: no `helperCall`), none awaited
  that can delete its agent, none deleted. 400, 404 as `Http.handler`;
  501 without `cleanup`. scripts/calls.mjs checks it (golem-calls-list,
  -ended, -scope, -cancelled, -gate, -cli); to run in a Golem slot.
- 2026-12-17: what criterion 11 still lacks on Golem, so the ticket stays
  in progress: calls queued in Golem's invocation queue (triggered calls
  not yet dispatched, with their idempotency keys) need each actor
  agent's oplog read (`PendingAgentInvocation`), not yet done; an
  actor's own timers are in its snapshot, but `inspect`'s `timers` carry
  no handle, so they are not listed as calls (shown by `shem inspect`);
  a `triggerAt` made inside an actor or a function's worker is held with
  ticket 71's router rewrite. No receipt's `ended` time: the inbox keeps
  none.
- 2026-12-17: scripts/calls.mjs fixed after the first Golem run
  (ticket 65's Log): `golem-calls-gate` sends its requests without
  credentials (they sent the token: 200), `golem-calls-cli` runs the
  core's bin, and `golem-calls-scope` pages one a page within one
  counter's calls, not over every call on the server (90 s silent).
- 2026-12-17: Golem's queued calls built (branch t67-golem-queued, merged
  to main). `GET /?calls` also lists triggers waiting in an actor agent's
  invocation queue: the agents with invocations queued (Golem's
  `pendingInvocationCount`: for one actor its agent's metadata, else one
  `workers/find` listing per component, `findQueued`), each one's oplog
  read over Golem's REST API (`actorOplog`, ticket 69's paged read, no
  AbortSignal), and its `deliver`s queued (`PendingAgentInvocation`) and
  not started (`AgentInvocationStarted` with the same Golem idempotency
  key, else the same wire) nor cancelled (`CancelPendingInvocation`)
  listed as `keptCall` lists a kept wire: `triggered`, `pending`, with
  Shem's idempotency key and when it was queued as `submitted`, a `~keyed`
  wire's actor key used for an agent keyed by a hash (`queuedOfOplog` in
  shem's internal/history.ts; `queuedCalls` in shem-golem.ts, one
  dispatch in `callsRoute`). A request a caller waits on is no kept call;
  a receipt's is listed from its inbox. Reads only, behind the inspection
  gate (decision 502); no host oplog API, no card change. Tested in
  test/cli-history.ts HI12 (keyed and keyless starts, a cancel, an update
  and an omitted entry, REST items). scripts/calls.mjs
  `golem-calls-queued` (triggers sent while a `turnonce` actor spins its
  first turn, listed with their keys, gone once run) is written and not
  yet run on Golem. Unverified until then: that `workers/find` items
  carry `pendingInvocationCount` (read as 0 where absent) and the method
  name Golem gives a queued `deliver` (matched as `deliver` or
  `<type>.{deliver}`). Still outside this ticket: an actor's own timers
  and a `triggerAt` made inside an agent (decision 504, with ticket 32).
- 2026-12-17: Golem's queued calls verified on Golem (S7 on main
  8aa9f93f, then scripts/calls.mjs alone: 7 of 7 ok). `workers/find`
  carries `pendingInvocationCount` and the queued `deliver`'s method name
  as the code reads them: the queued triggers were listed as triggered,
  pending, with their idempotency keys, and gone once run. The first S7
  run failed only on the check's order: all three triggers were sent at
  once, and the third took the actor's spinning first turn, so it never
  queued. The first is now sent alone, its 202 awaited, then the other
  two. The same S7 run found shem-golem's setup red since b29fce9b: the
  static inspection-gate check did not know `queuedCalls`, which reads
  `actorOplog` inside `callsRoute`, after the gate. Fixed in 8aa9f93f,
  with a mutant (`queuedCalls` answered before the gate).
- 2026-12-17: decision 504 is all ticket 32's now (main-18, with decision
  509): router-made timers move into the actor's own snapshot there, with
  its mutant, and ShemTimer goes. This ticket's actor-own timers close
  when ticket 32 lands and its checks show them listed; nothing more is
  built for them here.
- 2026-12-17: with ticket 32's A.3 (decision 504), Golem keeps an actor
  method's timed call among the actor's own timers, by id, and
  `GET /?calls` scoped to that actor and key lists them (its new
  read-only `timed`), as `shem inspect` shows them; a function's timed
  call is its timed worker's, listed by its `timedLook`. Decision 562
  makes the one-actor-at-a-time listing the rule on every provider.
  Checks: scripts/timers.mjs `golem-timers-listed`, scripts/calls.mjs;
  run on Golem 2026-12-17 (175abc8f and
  after, alone, load under 10): all pass.
- 2026-12-19: the Golem timers that `ShemTimer` holds were checked for
  ticket 32 (an agent, on the coordinator's word; main-18: go). They
  are only the router's `Trigger-At` timed triggers, and `shem calls`
  already lists them read-only. `restCalls`' `want.timers` runs one
  `workers/find` listing of the `ShemTimer` agents and calls `look` on
  each. The listing was verified on Golem by scripts/calls.mjs
  (`golem-calls-list` and `-cancelled`, 7 of 7 on 2026-12-17). Nothing
  more is built here.
  Ticket 32's file now has a section "ShemTimer today, for its
  replacement", with file:line for each part: what each timer holds,
  where it is made, fired, cancelled and listed, its checks, and what
  is not ShemTimer's. That last part covers an actor's own timers (in
  its snapshot, `State.timers`) and a `triggerAt` inside an agent (a
  Golem scheduled invocation). Ticket 32 lists them when it moves them
  into the actor's snapshot, and this ticket's criterion 11 closes on
  that ticket's checks, as the entry above says.
- 2026-12-20: branch t67-on-32 (an agent, on main-18's go: cut from
  receipt-retention, never pushed to it; parked until ticket 32 lands,
  then merged, its Golem checks run in the first slot after). Both
  listings were in place on this branch: an actor's timed calls from its
  own timers (`timed`, one actor at a time, decision 562) and a
  function's from the timer agents (`timedLook`, decision 599), a
  `triggerAt` made inside an agent kept the same way as a router's
  `Trigger-At`. Added:
  - the router's two mappings moved into the core as
    `actorTimedCalls` and `keeperTimedCalls` (internal/inspection.ts),
    tested in test/cli-calls.ts CALLS15 with two compiled-module
    mutants (an actor's timer id dropped; a keeper entry of any handle
    listed), both failing it;
  - scripts/calls.mjs `golem-calls-in-agent` (`intimer` makes a
    `triggerAt` an hour ahead to `marker.mark` and to `stamp`: each
    listed in its scope with its reference, gone once cancelled) and
    `golem-calls-in-agent-fired` (due in 6 s: listed, then gone once
    fired), written, not yet run;
  - the Shem guide and the CLI guide's `shem calls` section say a
    `triggerAt` made inside an agent is listed.
  Supersedes for this design the work on branch t67-listing (main's
  code), which stays parked.
- 2026-12-20: this ticket's last piece rides in ticket 32 (main-18's
  ruling). Branch `t67-on-32` at 17405373, on ticket 32's tree
  (origin/receipt-retention-merge-safety at 765aaf1a), lists a `triggerAt`
  made inside an agent as a router's `Trigger-At` is listed: an actor's from
  its own timers (`timed`), a function's from the timer agents
  (`timedLook`), through the core's `actorTimedCalls` and `keeperTimedCalls`
  (core CALLS15, with two mutants). Checked on one throwaway Golem 1.6.5
  server at nice 19 on main-18's grant: scripts/calls.mjs 9 ok, 0 not ok, no
  G34, `golem-calls-in-agent` and `golem-calls-in-agent-fired` included.
  Ticket 32's lead merges the branch into 32's; this ticket closes in the
  same push that lands 32 on main. Branch `t67-listing` (main's code before
  32) is superseded.
- 2026-12-24: closed with ticket 32's landing on main (6810ff9d, decision
  710), as planned. Its nine Golem checks (scripts/calls.mjs, `golem-calls-*`)
  passed in full-main-1's shared part and in the shared part rerun alone on
  7ebf63e5 (304 ok), and its core and CLI checks in each setup part since.
