---
id: 69
title: "shem history shows an actor's log where a provider keeps one"
state: open
kind: feature
area: [core, http, provider-golem, provider-cluster, provider-cloudflare, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: null
closed_by: null
---

## Problem

Replay-style debugging (Golem's oplog, Temporal's `show`, Restate's journal;
research/shem-cli-landscape.md) needs a history. Shem keeps snapshots, not a
journal, on memory, SQLite and Cloudflare; Golem keeps an oplog, and Cluster
keeps a window of inputs (its message rows), not a journal of turns.

## Expected

`shem history <actor> <key> [--json] [--limit n] [--after turn]` prints the
actor's turns, oldest first (each turn's input wire, the wires it sent, and
its state after, where kept), on a provider that keeps a log: Golem, whose
oplog is read and mapped to Shem's wires. Everywhere else it says plainly
that the provider keeps no history (exit 5, "not supported here", with the
reason; decisions 496 and 501): memory, SQLite
and Cloudflare keep snapshots only, and on Cluster Shem's own collector
deletes processed messages after its `RETENTION`. A route, `GET
/<actor>/<key>/history`, serves it on every router (Golem's answers it; the
others answer 501), behind ticket 65's inspection gate (decision 496).

## Plan

- Golem: read the actor agent's oplog through Golem's REST API, paged, as
  shem-golem's scripts/deploy-check.mjs does (`components/<id>/workers/
  <agent>/oplog?count=&from=`, following `next.nextOplogIndex`); the router
  needs the host's `cleanup` URL and token for it. (scripts/oplog-read.mjs,
  which the first write-up named, reads only which agents a server's
  databases hold, not their entries.) Map each `deliver` invocation to its
  input wire, and the snapshot taken after it (the actor agent snapshots
  after every invocation) to the state after; Golem leaves out an entry's
  body over a size, giving only its type, time and size (deploy-check.mjs
  notes it), so such a turn shows its size, not its value.
- Native first (decision 496, research/shem-provider-native-listing.md):
  history is read where a platform keeps one (Golem's oplog, with each
  entry's timestamp and idempotency key), never replicated; Shem stores no
  journal for this ticket.
- Cluster: Effect Cluster's message storage keeps a processed message until
  it is cleared; it is Shem's own `collector` (`shem-cluster.ts`,
  `RETENTION`, one hour) that deletes processed rows. So the table holds a
  window of inputs (`payload`, Shem's `Envelope`), no states: not a journal
  of turns. Lean: a documented limit, not a partial history.
- Every router without a log answers 501 with `Cache-Control: no-store`
  and `{"error": ..., "unsupported": "history", "instead": "shem
  inspect"}` (fields pinned by ticket 79); `exitOf` maps 501 to exit 5, and
  in process the CLI exits 5 too (decision 496).
- Optionally an opt-in journal on SQLite (a store option) later; not in this
  ticket.

## Done when

- Golem's test reads a history after a few calls and finds each call's
  input, in order, and the state after it; the other providers answer 501
  and the command exits 5 with the reason.
- The docs list which providers keep one (guides/cli.md, guides/http.md,
  the guide, the Providers overview).

## Spec

`shem history <actor> <key>` shows what happened to one actor, turn by
turn, where its provider keeps a log. It is read-only and never replays or
reverts (Golem's `agent revert` stays Golem's).

- **Arguments.** `<actor>` and `<key>`, as for `inspect` (ruling D3).
- **Options.** `--limit <n>` (default 100, 1 to 1000) and `--after <turn>`
  page by turn; `--json`; `--raw` prints the platform's own entries
  unmapped (Golem's oplog entries as its REST API answers them), for what
  the mapping leaves out. Global `--app`, `--url`, `-H`.
- **Output, `--json`.** `{"actor":"counter","key":"arg:{\"start\":0}",
  "turns":[{"turn":1,"at":"2026-12-16T10:00:00.000Z","input":{"wire":
  "invoke","method":"add","handle":"c-8a2e...","argument":{"by":2}},
  "sent":[{"to":"external","wire":"end","end":{"result":2}}],"state":
  {"n":2}}],"next":null}`. `sent` lists the wires the turn sent (to other
  actors, functions and callers) where the log shows them; `state` is the
  state after the turn, or `{"omitted":<bytes>}` when the platform left the
  body out; `at` the log's time.
- **Output, text.** One block per turn: `turn 1  2026-12-16T10:00:00Z
  invoke add {"by":2}`, then indented `-> end {"result":2}` lines and
  `state {"n":2}`.
- **Exit codes.** 0 shown; 2 a usage mistake (unknown actor, `fn/...`, a
  key that does not decode, no actor with that key: 404 in calls' words); 3
  no application answered; 4 the `inspection` verifier refused (401) or
  inspection is off (403); 5 not supported here: a provider that keeps no
  history (501, or in process: `shem: <provider> keeps no history of an
  actor's turns, only its latest snapshot; see shem inspect`), or a Shem
  405 from an older router (exit 5, decisions 496 and 501).
- **Route.** `GET /<actor>/<key>/history?limit=&after=`: 200 with the
  `--json` document on Golem's router; on every other, 501 with
  `Cache-Control: no-store` and `{"error": ..., "unsupported": "history",
  "instead": "shem inspect"}`.

By provider:

| Provider | History | In process | `--url`, `serve` |
| --- | --- | --- | --- |
| memory | none (snapshots only) | exit 5, said | 501, exit 5 |
| SQLite | none (snapshots only) | exit 5, said | 501, exit 5 |
| Cluster | none (inputs for `RETENTION`) | (not in process) | 501, exit 5 |
| Cloudflare | none (snapshots only) | (not in process) | 501, exit 5 |
| Golem | the agent's oplog | (not in process) | the router reads it |

- In process on memory or SQLite the command exits 5 with the reason as soon
  as it knows the provider (from `--provider`, ticket 57, without building
  anything; else once the module's Layer is built).
- On Golem the history starts where the oplog starts: an agent updated to a
  new revision by snapshot (Shem's deploys, ticket 13) may begin with that
  snapshot rather than its first turn. Whether Golem keeps entries from
  before a snapshot is to check; what is shown says where it starts.
- On Golem the router needs `cleanup` (its REST URL and token); without it,
  501 naming `cleanup` (exit 5; a documented limit).

It refuses: `fn/<name>` (a function call has no actor log; Golem's worker
agents for functions are out of scope), a missing key, and every provider
without a log.

Open questions:

- How much of a turn's output the oplog shows: a sent wire is another
  agent's invocation, which the actor's own oplog may record only as a host
  call; the mapping's reach is to establish when implementing.
- Whether Golem keeps oplog entries before the latest snapshot (the actor
  agent snapshots after every invocation); if not, the history is short and
  the docs say so.
- Cluster's retention window as a partial history (lean no: a window of
  inputs without states is easy to misread).
- An opt-in journal for SQLite, so the local loop has history too (a later
  ticket).

## Use cases

- A developer on a Golem deployment sees a counter at 7 where they expected
  5, runs `shem history counter '{"start":0}' --url $GOLEM_URL`, and finds
  the turn whose duplicate `add` explains it.
- A coding agent reproducing a bug reads `--json` turns, takes the inputs,
  and replays them as `shem call`s against a local `shem serve` to compare.
- A script on SQLite calls `shem history` and gets exit 5 ("not supported
  here") with the reason, so it falls back to `shem inspect`, without
  guessing from silence; a typo in the actor's name is exit 2 instead, so
  the fallback never hides it.
- An operator after a Golem deploy checks with `--raw` where an agent's
  oplog starts and that its update was applied from Shem's snapshot.

## Help sketch

```text
DESCRIPTION
  show an actor's turns (input, wires sent, state after) where its
  provider keeps a log: Golem's oplog; elsewhere, say there is none

USAGE
  shem history [flags] <actor> <key>

ARGUMENTS
  actor string   an actor type's name
  key string     its key: JSON, null, arg:... create:...

FLAGS
  --limit n      at most n turns (1 to 1000, default 100)
  --after turn   the turns after this one
  --raw          the platform's own entries, unmapped
  --json         as JSON

INHERITED FLAGS
  --app module                the application module
  --url base                  a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'  send a header with --url (repeatable)

EXAMPLES
  # a counter on Golem
  shem history counter '{"start":0}' --url $GOLEM_URL
  turn 1  2026-12-16T10:00:00Z  invoke add {"by":2}
    -> end {"result":2}
    state {"n":2}

  # on SQLite
  shem history counter '{"start":0}'
  shem: ShemProvider.persistent keeps no history of an actor's turns,
  only its latest snapshot; see shem inspect     (exit 5)
```

## Acceptance criteria

1. On Golem, after `add by:=2` then `next` on a counter, `shem history
   counter '{"start":0}' --json` lists two turns in order with those inputs
   (method and argument) and the state after each, and exits 0.
2. A turn whose state body Golem left out shows `{"omitted": <bytes>}`, not
   an error.
3. `--limit` and `--after` page by turn with no turn repeated or skipped;
   `--raw` prints Golem's entries unmapped.
4. Reading a history changes nothing: the actor's next call answers as it
   would have, and no turn is run for the read (the router reads the oplog,
   it does not invoke the actor).
5. On memory and SQLite, in process, the command exits 5 with the reason on
   stderr, and changes nothing in the store.
6. Over `--url` to `Http.handler` (memory, SQLite), a Cluster runner and the
   Cloudflare Worker, `GET /<actor>/<key>/history` is 501 with
   `Cache-Control: no-store`, `error`, `"unsupported":"history"` and
   `"instead":"shem inspect"`, and the command exits 5.
7. On Golem without `cleanup`, the route is 501 naming `cleanup`, exit 5.
8. An actor never created is 404 `no actor "counter" with key "..."`, exit
   2; `fn/greet`, an unknown actor and a key that does not decode exit 2.
9. Over `--url`, the route is 403 `{"error":"inspection is not enabled on
   this server"}` (exit 4) without an `inspection` verifier, 401 (exit 4)
   when its verifier refuses.
10. Unreachable `--url` exits 3.
11. `shem history --help` prints the help on stdout and exits 0; the docs
    list which providers keep a history, and what Golem's shows (where it
    starts, omitted bodies).

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: tightened from the research. Expected: paging, the route on
  every router (501 where there is no log), Cluster's retention named; Plan:
  corrected, scripts/oplog-read.mjs reads agents' keys, not oplog entries; the
  REST oplog read deploy-check.mjs uses instead, omitted bodies; `area` gains
  `http` and `provider-cloudflare`.
- 2026-12-16: native-first listing and metadata (decision 496,
  research/shem-provider-native-listing.md); Cloudflare enumerates by its
  REST API.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-17: ticket 79 (shem output-schema) is in: add `history`'s outputs to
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
