---
id: 66
title: "shem inspect shows an actor's state"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: "shem inspect and GET /<actor>/<key> show one actor on every provider, read-only, behind the inspection gate; an inspect MCP tool; Golem check written, to run in a slot"
closed_by: f6182a22
---

## Problem

When an actor misbehaves the first question is what it holds, and nothing
shows it: its state is private behind its methods. John decided `inspect`
shows the raw state, encoded with the actor's state Schema (decision 495).
Restate's `state get` and Temporal's `describe` are the analogues
(research/shem-cli-landscape.md, Patterns 3 and 4).

## Expected

`shem inspect <actor> <key> [--json]` prints one actor, read-only: its state
as JSON (encoded by its implementation's state Schema, as its snapshot holds
it), its active mode and the mode's state, the calls it has open (its
requests, by slot and key), the invocations it is serving, its timers and
its pending outbox, and its turn count. A route, `GET /<actor>/<key>`, serves
it on every router, behind the inspection gate of ticket 65 (decision 496);
in process the provider is read directly.

## Plan

- A provider capability `inspect(actorType, id)` returning the snapshot's
  parts (`HostSnapshot`: the engine tree `node`, `outgoing`, `incoming`,
  `turn`; the timers and triggered entries kept beside it; on Cloudflare the
  stored sends not yet gone). The tree is stored encoded, so the server
  prints what it holds and need not decode it; the server, which has the
  implementation, splits the tree into state and modes.
- An actor never created: `no actor "a" with key "k"` (404), the words
  calls use (decision 487). Inspect never creates an actor: an `arg:` key
  never called is reported missing, not brought to life.
- A snapshot the running code cannot read (ticket 13,
  `SnapshotUndecodable`) is still shown, as stored, marked unreadable with
  the reason: inspecting it is how one debugs that case.
- Editing state stays out (it would bypass methods); a later ticket if ever
  wanted.
- Cloudflare: the Worker forwards to the actor's object, which reads its
  storage (`host#<n>`, its alarm's list, its stored sends). Golem: a
  read-only method on the actor agent beside `exists` and `waiting`, which
  the router calls. Cluster: its store, from any runner.

## Done when

- The provider property suite checks that inspect after a sequence of calls
  shows the state the interpreter predicts, and that inspecting changes
  nothing, on every provider.
- test/cli.ts checks the command, its refusals and exit codes; documented in
  guides/cli.md, guides/http.md and the guide's command-line section.

## Spec

`shem inspect <actor> <key>` shows what one actor holds now. It is
read-only: it runs no turn, fires no timer, sends nothing and writes no
snapshot.

- **Arguments.** `<actor>` and `<key>`, the key in the CLI's three forms
  (JSON constructor argument, `null` for a singleton, `arg:...` or
  `create:...` as Shem prints it; ruling D3). A key that does not decode
  under the constructor's Schema is 400 (exit 2, with `issues`).
- **Options.** `--json`; `--state` prints only the state's JSON (for `jq`
  and diffs). Global `--app`, `--url`, `-H`.
- **Output, `--json`.** One document, indented on a terminal:

  ```json
  {"actor":"desk","key":"arg:\"d1\"","turn":7,"readable":true,
   "state":{"log":["approved"]},
   "mode":{"name":"counting","state":21,"mode":null},
   "calls":[{"slot":"search","key":"tea","target":"fn/search",
             "handle":"c-8a2e..."}],
   "serving":[{"handle":"c-41f0...","method":"submit",
               "caller":"desk/arg:\"d1\""}],
   "timers":[{"at":"2026-12-24T09:00:00.000Z","wire":"invoke",
              "method":"add"}],
   "outbox":[{"to":"counter/arg:{\"start\":0}","wire":"invoke"}]}
  ```

  `state` is the root's state as stored (`null` for an actor with none);
  `mode` is the active mode, nested for a mode with modes of its own, or
  `null`; `calls` its open requests (slot, key, target, handle); `serving`
  the invocations it serves (handle, method, caller: an actor's id, a
  function, or `external` for HTTP and receipts); `timers` its scheduled
  wires (time, and the method for a trigger; an id once ticket 71 gives
  one); `outbox` sends stored and not yet delivered (Cloudflare and Golem
  keep these; memory, SQLite and Cluster answer `[]` between turns). With
  `"readable":false`, a `reason` says why the running code cannot read it,
  and `state` is the stored tree, undivided.
- **Output, text.** A short summary: the id and turn, then `state` (its JSON,
  compact), `mode`, and one line per open call, served invocation, timer and
  outbox entry; `none` for an empty part.
- **Exit codes.** 0 shown (an unreadable snapshot too); 2 a usage mistake: a
  missing argument, unknown actor (`no actor "x"`), `fn/...`, a key that
  does not decode, or no actor with that key (404 `no actor "desk" with key
  "arg:\"d9\""`); 3 no application answered; 4 the `inspection` verifier
  refused (401) or inspection is off (403), as ticket 65; 5 not supported
  here: a deployment's router answered the `GET` with a Shem 405 (it may
  run an older Shem), as ticket 65 (exit 5, decisions 496 and 501).
  Every provider can inspect, so no 501 is expected here.
- **Route.** `GET /<actor>/<key>` (key URI-encoded or `~` base64url, as
  every route), 200 with the `--json` document; 404 and 400 in the words
  calls use; 401 and 403 from the gate.

By provider:

| Provider | In process | `--url` and `serve` |
| --- | --- | --- |
| memory | only actors made by this command: 404 | the server's actor |
| SQLite | the store's snapshot | the server's store |
| Cluster | (not in process) | the store, from any runner |
| Cloudflare | (not in process) | the object's storage, alarm and sends |
| Golem | (not in process) | the agent's state, by a read-only method |

- In process on memory, every key is 404, with the memory note on stderr
  pointing at `shem serve` (ticket 56).
- In process on SQLite, building the Layer starts the provider, which
  resumes what the store holds (due timers fire, triggered calls run) before
  the actor is read, as with every command; the command says so on stderr
  when it happens. Inspect itself changes nothing.
- On Golem the read is an invocation of the agent, so it appears in the
  agent's oplog (Golem records every invocation) and wakes a suspended
  agent; it changes no Shem state. Inspecting an id never created leaves no
  agent behind (the router's lookup cleans up, as for calls).
- On Cloudflare the read wakes the object; a stored send it holds is not
  sent by the read (only its alarm or a wire sends it).

It refuses: a function (`fn/<name>`), a missing key, a key in none of the
three forms, and any edit of state (no such option exists).

Open questions:

- Whether the Golem read should avoid the oplog entry (Golem's agent
  metadata may not carry Shem's state: a read method is the lean).
- Whether in process on SQLite the store should be read without starting
  the provider, so nothing resumes first (lean: yes, if the store can be
  opened without hosting; else the stderr note).
- The text form's layout, once ticket 79 settles every command's output.

## Use cases

- A developer whose counter answers 4 when they expected 5 runs `shem
  inspect counter '{"start":0}'` and sees the state and the trigger still
  waiting in `timers`.
- A coding agent, after a failing property run, inspects the actor the
  failure names with `--json` and compares `state` with what the
  interpreter predicts.
- A script waits until a review desk leaves `reviewing`: it polls `shem
  inspect desk '"d1"' --json | jq -r .mode.name` until it reads `idle`.
- An operator after a deploy whose snapshot the new code cannot read (ticket
  13) inspects the actor and reads `"readable":false` and the reason, without
  waking its callers.
- CI diffs `shem inspect --state` before and after a migration run to check
  the state survived unchanged.

## Help sketch

```text
DESCRIPTION
  show one actor, read-only: its state (as its state Schema encodes
  it), mode, open calls, served invocations, timers and outbox

USAGE
  shem inspect [flags] <actor> <key>

ARGUMENTS
  actor string   an actor type's name
  key string     its key: JSON ('{"start":0}', '"alice"'), null, or
                 arg:... create:... as Shem prints it

FLAGS
  --state   print only the state's JSON
  --json    the whole actor as one JSON document

INHERITED FLAGS
  --app module                the application module
  --url base                  a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'  send a header with --url (repeatable)

EXAMPLES
  # a counter, as text
  shem inspect counter '{"start":0}'
  counter arg:{"start":0}  turn 3
  state    {"n":3}
  mode     none
  calls    none
  serving  none
  timers   2026-12-24T09:00:00.000Z add
  outbox   none

  # only the state
  shem inspect counter '{"start":0}' --state
  {"n":3}

  # no such actor
  shem inspect counter create:00000000-0000
  {"error":"no actor \"counter\" with key \"create:00000000-0000\""}
  (on stderr; exit 2)
```

## Acceptance criteria

1. Given a persistent counter after `add by:=2` twice from `start:0`, `shem
   inspect counter '{"start":0}' --state` prints its state as its state
   Schema encodes it and exits 0.
2. `--json` prints one document with `actor`, `key`, `turn`, `readable`,
   `state`, `mode`, `calls`, `serving`, `timers` and `outbox`; indented on a
   terminal, compact in a pipe.
3. A machine with modes shows the active mode's name and state, nested for a
   `Mode.make` with modes of its own, and `null` when none is active.
4. An actor with an open `Call.many` request shows it in `calls` with its slot
   and key; an actor serving a submitted call shows its handle in `serving`;
   a pending `trigger --at` shows its time in `timers`.
5. Inspecting changes nothing: the snapshot, timers and outbox are identical
   before and after, and no turn runs (property suite, every provider).
6. A key never created (`create:` unknown, or an `arg:` key never called) is
   404 `no actor "counter" with key "..."`, exit 2, and the actor is not
   created by the attempt (a later `inspect` is still 404; on Golem no agent
   remains).
7. An unknown actor type, `fn/greet`, a missing key, and a bare-word key
   exit 2 with the words the CLI uses for calls.
8. A snapshot written by Schemas the running code cannot read is shown with
   `"readable":false` and a `reason`, exit 0.
9. Over `--url`, the route is 403 `{"error":"inspection is not enabled on
   this server"}` (exit 4) on a router without an `inspection` verifier,
   401 (exit 4) when its verifier refuses, and 200 when it accepts; a Shem
   405 from an older router exits 5.
10. In process on memory every key is 404 with the memory note on stderr.
11. The same sequence of calls gives the same `state`, `mode` and `calls` on
    memory (via `serve`), SQLite, Cluster, Cloudflare (Miniflare) and Golem
    (property suite); `outbox` may differ only where the docs say a provider
    keeps one.
12. Unreachable `--url`, or a Layer that fails, exits 3.
13. `shem inspect --help` prints the help on stdout and exits 0; guides/
    cli.md, guides/http.md and the guide document the command, the route and
    each provider's behaviour (Golem's oplog entry, SQLite's resumption).

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: tightened from the research. Expected: route named (`GET
  /<actor>/<key>`), turn count added; Plan: what the snapshot holds, inspect
  never creates, an unreadable snapshot (ticket 13) is shown, Golem by an
  agent method.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-17: ticket 79 (shem output-schema) is in: add `inspect`'s outputs to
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
- 2026-12-17: built on the `cli-inspection` branch. `inspectedOf`
  (internal/inspect.ts, exported from shem/provider) splits a stored
  snapshot by the implementation (readability as ActorHost decides it:
  `print` and a strict restore); each provider reads its parts and the
  route (`inspectionPath`'s `Inspect`, Http.ts's `inspectOne`) answers
  200 with `Cache-Control: no-store`, 400, 404, 501. Memory and SQLite
  read the host or the store's row and its timers (test/cli-inspect.ts,
  IN1 to IN13 but IN11; the provider property suite, memory, SQLite and
  over Http: the state the model predicts, unchanged by inspecting, a key
  never called missing twice); Cluster the shared store from any runner
  (test/ticket66.ts: as memory shows it, the gate, no row changed);
  Cloudflare a read-only `/inspect` on the object, read before anything a
  load does (test/ticket66-inspect.mjs on Miniflare); Golem a read-only
  `inspect` method on the actor agent, asked by a new router function
  only once `isThere` (Golem's agent metadata, a get: no list, no find, no
  REST call) says the agent exists, so a key never created makes no agent
  (scripts/inspect.mjs, in test.sh, written and not run: to run in a
  slot; type-checked only). An `inspect` MCP tool (ticket 62; MCP11).
- 2026-12-17: choices made in building it. `--state` with `--json` is a
  usage mistake (exit 2). A mode that is a call is listed in `calls` with
  the mode's name as slot and `""` as key; creations are calls; a sleep
  is a timer, not a call. In process on SQLite the provider starts as
  for every command (the open question's lean, reading without starting,
  needs a store opened without hosting, which LocalSystem has not): a note
  on stderr counts the work it resumed (`resumedWork`). The Golem read is
  a method (the open question's lean), one oplog entry per inspect. The
  text layout is as the help sketch.
- 2026-12-17: adjustments to the spec. Cluster's `timers` list only the
  timers still in the actor's stored outbox: a timer handed over becomes a
  DeliverLater message in Cluster's own SqlMessageStorage, which the
  provider cannot read (its SqlClient is not exposed to the provider
  Layer); documented. Golem's `outbox` is the wires it sent itself and has
  not delivered (`local`), its timers the agent's own. On Golem, a key
  never created is refused before any agent is asked (no agent made,
  rather than one made and reaped); a narrow race remains where an agent
  reaped between the metadata check and the call is made again, empty,
  and answered 404. Criterion 6's "no agent remains" on Golem is checked
  by a second 404 only: listing on Golem is held for John's ruling.
- 2026-12-17: not on this branch: the agent skill
  (`code/shem/skills/shem/SKILL.md`, ticket 80) is on main and not here,
  so `shem inspect`'s line (and `shem actors`', ticket 65) is added when
  the branch is rebased: under exploring, `shem inspect counter
  '{"start":0}' --state` with one sentence (one actor, read-only: state,
  mode, calls, serving, timers, outbox; `--json` the document).
  test/cli-skill.ts (SKILL2) enforces it after the rebase. Found in
  passing: a provider's defect log in a CLI command (LocalSystem's
  `Effect.logError`) goes to stdout, not stderr; test/cli-inspect.ts IN8
  filters it.
- 2026-12-17: rebased onto main with ticket 80: `shem inspect`'s line in
  the skill, in section 4 beside `shem actors` (an actor must exist to be
  inspected, so the example runs against `shem serve` after the submit
  that creates it, not under exploring), run by SKILL3.
- 2026-12-17: the defect log on stdout is fixed on main (ticket 42's
  Log, test/cli-defect-log.ts); IN8 no longer filters stdout, which now
  holds the document alone.
- 2026-12-17: listing on Golem is no longer held (decision 502), so
  criterion 6's "no agent remains" on Golem is also checked by the
  type's listing: scripts/inspect.mjs's `golem-inspect-missing` asserts
  that `GET /counter` lists neither never-created key; to run in a Golem
  slot.
- 2026-12-17: scripts/inspect.mjs fixed after the first Golem run
  (ticket 65's Log: its "without credentials" request sent the token;
  its CLI check ran Golem's copy of Shem). It now sends every inspect
  request (200, 400, 404) without credentials and with another token,
  401 each, and runs the core's bin, bounded.
