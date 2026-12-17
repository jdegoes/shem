---
id: 68
title: "shem events follows calls as they are delivered"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: agent (branch cli-inspection)
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: "shem events and GET /?events follow the wires delivered to actors on memory and SQLite, behind the inspection gate; Cloudflare objects log each event, read with --wrangler; Golem's --golem follows an actor's agent's oplog (no log line per call, decision 502); Cluster answers 501; an events MCP tool; Golem check written, to run in a slot"
closed_by: f6182a22
---

## Problem

Watching an interaction is how one debugs actors; `wrangler tail`, `golem
agent stream` and `convex logs` do it (research/shem-cli-landscape.md,
Patterns 6). Shem has `ShemProvider.events` (every wire delivered,
process-wide) but only in process, and empty where a provider does not
observe.

## Expected

`shem events [<actor> [<key>]] [--json]` prints each wire as it is delivered
to an actor (init, invoke, call, element, end), one JSON line each, until
stopped, or until `--limit` lines or `--for` a duration. Against `shem serve`
and any `Http.handler` server it reads that server's `ShemProvider.events`
through an NDJSON route (`GET /?events`, behind ticket 65's gate,
decision 496). In
process it runs the application and prints what it delivers meanwhile (on
SQLite, the store's resumed work). For Cloudflare and Golem deployments,
whose routers have no process-wide stream, it reads the platform's log
stream (`wrangler tail`, `golem agent stream`) instead, mapped to the same
lines where it can; Cluster has no stream yet.

## Plan

- New route streaming `events` as NDJSON with filters (`actor`, `key`), on
  `Http.handler`; Cloudflare's and Golem's routers answer 501 (`Cache-Control:
  no-store`, `{"error", "unsupported", "instead"}`) with the platform's
  command to use in `instead`; the CLI exits 5 (decision 496).
- `ProviderEvent` today carries `actor` as `<type>/<key>`, the wire's kind,
  and a handle and method where the wire has them: no time and no values.
  The line adds the time it was seen; values stay out (see Open questions).
- Cloudflare: each object logs the same event as one structured line, so
  `wrangler tail --format json` carries it, and the command maps those lines
  back. Golem: likewise through the agent's log, read with `golem agent
  stream` for one agent.
- Cluster: its provider has no `events` (only memory and SQLite observe
  today, through the local system's observer): a documented limit, or each
  runner's events through its own route (to decide).

## Done when

- A test follows events while calls run in process (SQLite), over `serve`,
  and on Miniflare through the Worker's logs; the lines match the wires the
  calls delivered, in order per actor.
- Documented in guides/cli.md, guides/http.md, the guide, and each
  provider's source and limits in the Providers overview.

## Spec

`shem events` follows an application as it runs: one line per wire
delivered to an actor, in the order the provider delivers them to that
actor. It changes nothing; it only observes.

- **Scope.** No argument: every actor. `<actor>`: actors of that type.
  `<actor> <key>`: one actor (key in ruling D3's forms). Function calls run
  outside actors are not wires delivered to an actor, so they show only as
  the `call` wire to the actor that made them (or not at all from outside):
  `fn/<name>` is refused.
- **Options.** `--limit <n>`: stop after n lines, exit 0. `--for
  <duration>` (`30s`, `5m`): stop after that long, exit 0. `--json` is the
  only output (each line is JSON already; the flag is accepted for
  uniformity). `--wrangler <worker>` and `--golem` choose a platform's
  stream (below). Global `--app`, `--url`, `-H`.
- **Output.** One compact JSON line per wire on stdout, flushed as it
  comes:

  ```json
  {"at":"2026-12-16T10:00:00.123Z","actor":"counter",
   "key":"arg:{\"start\":0}","wire":"invoke","method":"next",
   "handle":"c-8a2e..."}
  ```

  (one line; wrapped here). `actor` and `key` are split from the event's
  `<type>/<key>` (no actor name holds `/`); `method` only on `invoke`;
  `handle` where the wire has one; `at` the time the server saw it (the
  CLI's clock in process). A reader that stops early (`| head`) is not an
  error, as for streams today.
- **Exit codes.** 0 stopped by `--limit`, `--for` or a reader going away;
  130 on Ctrl-C (the CLI's convention); 2 a usage mistake (unknown actor, a
  key that does not decode, `fn/...`, bad `--limit` or `--for`); 3 no
  application answered, or the server went away mid-stream (connection
  lost); 4 the `inspection` verifier refused (401) or inspection is off
  (403); 5 not supported here: a provider with no stream (501 from the
  router, `{"error", "unsupported": "events", "instead"}`, or in process on
  memory), or a Shem 405 from an older router (exit 5, decisions 496 and 501).
- **Route.** `GET /?events&actor=<a>&key=<k>`: 200 with an NDJSON body of
  the lines above, open until the client goes away. Events delivered before
  the request are not replayed (no history: that is ticket 69's).

By provider:

| Provider | Source | Notes |
| --- | --- | --- |
| memory, in process | this command's provider | nothing reaches it: refused |
| SQLite, in process | this command's provider | resumed work while it runs |
| memory, SQLite, served | the server's `events` route | every wire |
| Cluster | none yet | 501, exit 5 |
| Cloudflare | `wrangler tail --format json` | `--wrangler`; whole Worker |
| Golem | `golem agent stream`, one agent | `--golem`; actor and key |

- **In process, memory.** No other command can reach a memory application
  in this process, so the command would print nothing for ever: it is
  refused as not supported here (exit 5, decision 496) with a pointer to
  `shem serve` (ticket 56).
- **In process, SQLite.** The command builds the Layer, which resumes the
  store's pending work: due timers, triggered calls, sends. It prints those
  wires while it runs, so `shem events --for 1m` on a store doubles as a
  short-lived worker. Said in the help.
- **Cloudflare.** `--url` to the Worker answers 501 naming `wrangler tail`.
  `--wrangler <worker>` runs `wrangler tail <worker> --format json` (Wrangler
  installed and logged in), keeps Shem's event lines and prints them in the
  same shape; Wrangler's own failures are reported as `shem:` lines with its
  exit status (exit 3). Any limit of `wrangler tail` itself (whether it
  samples under load is unverified here) is documented, not hidden.
- **Golem.** `--url` to the router answers 501 naming `golem agent stream`.
  `--golem` (with `<actor> <key>`, and Golem's environment flags passed
  through, for example `-E`) runs `golem agent stream` on that actor's agent
  and maps its Shem event lines. A type-wide or application-wide stream is
  refused on Golem (one stream per agent: exit 2).

It refuses: `fn/<name>`; memory in process; `--golem` without a key;
`--wrangler` and `--golem` together, or either with `--url`.

Open questions:

- Values: should lines carry the argument, element or end (`{"result":3}`)?
  Useful for debugging, but it is an application's data on a log stream:
  lean no by default, an opt-in on the server (`events: { values: true }`)
  if wanted.
- The end's tag (result, error, interrupted, defect) is not in
  `ProviderEvent` today; adding it is cheap and helps a reader (lean yes).
- Cluster: a route per runner (each runner's own deliveries), merged by the
  caller, or a documented limit.
- Whether `--wrangler` and `--golem` should come from ticket 78's named
  targets (a target knows its provider), rather than flags.

## Use cases

- A developer runs `shem serve` in one terminal and `shem events counter
  --url http://localhost:8787` in another, then calls the counter and
  watches its invoke, element and end wires arrive.
- A coding agent reproducing a hang runs `shem events desk '"d1"' --for 30s`
  beside a `shem call`, and sees the `invoke` arrive but no `end`.
- A CI step records `shem events --url $URL --for 2m > events.ndjson` during
  an end-to-end run and keeps it as an artifact for failures.
- An operator of a Cloudflare deployment follows one actor type with `shem
  events cart --wrangler shop-worker`, in the same lines as locally.
- A developer with a SQLite store runs `shem events --for 1m` to let due
  timers fire and watch them, without starting a server.

## Help sketch

```text
DESCRIPTION
  follow wires as they are delivered to actors (init, invoke, call,
  element, end), one JSON line each, until stopped

USAGE
  shem events [flags] [<actor> [<key>]]

ARGUMENTS
  actor string   an actor type (optional)
  key string     an actor's key: JSON, null, arg:... create:...

FLAGS
  --limit n           stop after n lines
  --for duration      stop after this long (30s, 5m)
  --wrangler worker   a Cloudflare deployment, through wrangler tail
  --golem             a Golem deployment, through golem agent stream
                      (one actor: give its key)
  --json              (each line is JSON already)

INHERITED FLAGS
  --app module                the application module
  --url base                  a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'  send a header with --url (repeatable)

EXAMPLES
  # one counter, on a local server, for a minute
  shem events counter '{"start":0}' --for 1m --url http://localhost:8787
  {"at":"...","actor":"counter","key":"arg:{\"start\":0}",
   "wire":"invoke","method":"next","handle":"c-8a2e..."}
  {"at":"...","actor":"counter","key":"arg:{\"start\":0}",
   "wire":"end","handle":"c-8a2e..."}
  (one line each; wrapped here)
```

## Acceptance criteria

1. Over `serve` (or `--url` to an `Http.handler` server), with `shem events
   --url ...` running, a call to `counter`'s `next` prints an `invoke` line
   with `method":"next"` and its handle, then that handle's `end` line, and
   nothing is printed before the command started.
2. A streaming call prints its `element` lines between its `invoke` and
   `end`, in order.
3. `<actor>` and `<actor> <key>` print only that type's or actor's lines.
4. `--limit 2` exits 0 after two lines; `--for 1s` exits 0 after a second
   with whatever came; `| head -1` exits without an error.
5. Ctrl-C exits 130; the server going away mid-stream exits 3 with a `shem:`
   line on stderr.
6. Following changes nothing: the calls made meanwhile answer exactly as
   without a follower (property suite).
7. In process on memory the command exits 5 and names `shem serve`; on
   SQLite, a timer due in the store fires while it runs and its wires are
   printed.
8. Over `--url`, the route is 403 `{"error":"inspection is not enabled on
   this server"}` (exit 4) without an `inspection` verifier, 401 (exit 4)
   when its verifier refuses.
9. `--url` to the Cloudflare Worker or the Golem router answers 501 with
   `Cache-Control: no-store`, `unsupported` and `instead`, and the command
   exits 5 naming `--wrangler` or `--golem`; a Cluster runner answers 501
   (exit 5) until its stream exists.
10. On Miniflare (and, documented, a real Worker), `--wrangler` prints the
    same lines for the same calls as `serve` does, from the objects'
    structured logs.
11. On Golem, `--golem counter <key>` prints that agent's lines; `--golem`
    without a key exits 2.
12. `fn/greet`, an unknown actor, a key that does not decode, `--for x`, and
    `--wrangler` with `--url` each exit 2.
13. `shem events --help` prints the help on stdout and exits 0; guides/cli.md,
    guides/http.md, the guide and the Providers overview document the
    command, the route, and each provider's source and limits.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: tightened from the research. Expected: in-process behaviour
  (memory refused, SQLite runs resumed work), `--limit`/`--for`, Cluster named
  (no `events` today: added to `area`), route spelled `GET /?events`; Plan:
  what `ProviderEvent` carries today.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-17: ticket 79 (shem output-schema) is in: add `events`'s outputs
  (each line) to `OUTPUTS` in `code/shem/src/shem/cli/outputs.ts` in the same
  commit that adds the command (its stdout's Schema, `stdoutJson`, its stderr,
  a `passthrough` or `prompt` where it has one), documented in guides/cli.md's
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
- 2026-12-17: built on branch `cli-inspection`. `GET /?events` on
  `Http.handler` (`followEvents`, `internal/inspection.ts`'s `eventsOf`,
  `eventLine`), behind the inspection gate: 200 NDJSON with
  `Cache-Control: no-store`, scoped by `actor` and `key`; 400 for `fn`,
  a key without its actor or one that does not decode, 404 an unknown
  actor; 501 where the provider has no `events`. `shem events`
  (`cli/events.ts`), its `Event` output schema, the skill's line, the
  MCP `events` tool (ticket 62), the guide, guides/cli.md, guides/http.md
  and the Providers pages.
- 2026-12-17: choices and adjustments. Open questions: values stay out;
  the end's tag is in (`ProviderEvent.end`, `{result, error, interrupted,
  defect}`); Cluster is a documented limit (501, exit 5); `--wrangler`
  and `--golem` stay flags (ticket 78 may name targets later). The
  local system now reports `init`, and the elements and end an
  invocation answers a caller that is no actor (an HTTP or in-process
  client) under the serving actor, so criterion 1's end line exists
  over `serve`; `ProviderEvent` marks those `toCaller: true`
  (held-bound's taps, which count elements delivered to an actor, skip
  them). `serve` flushes a response's headers at once (an event stream
  with nothing yet delivered otherwise never answered).
  Golem's passthrough flags go after `--` (`shem events counter <key>
  --golem -- -L`). In process on SQLite, work resumed at the very start
  may run before the command subscribes; the test uses a timer due
  2.5 s in. The MCP tool waits `wait` seconds (default 5, at most 60)
  or `limit` events, since a tool call must answer. Cloudflare and Golem
  write each event as a log line `shem-event {json}`; under
  `cloudflare-local` those lines are filtered off the command's stdout.
  Golem: `GET /?events` answers 501 from a new `eventsRoute` (one
  dispatch line), and each actor's agent logs its events from a new
  `logEvents`, called once after `host.receive` in `deliverOne`; no
  agent is listed or found (`--golem` names the one agent from the
  actor's id), and no `golemRest` call is added.
- 2026-12-17: tests. test/cli-events.ts (EV1 to EV5, EV7 to EV13:
  criteria 1 to 5, 7, 8, 9's exit and 405, 10 and 11 against stand-in
  `wrangler` and `golem`, 12, 13); the provider properties (memory, and
  `GET /?events` through `Http.handler`, each with a follower: the same
  outcomes and final state, and each add's invoke then end: criterion
  6); test/cli-mcp.ts MCP13; shem-cloudflare test/ticket68-events.mjs
  (T68-CF1 to 4, Miniflare: the Worker's 501 and gate, the objects' log
  lines equal per actor to memory's for the same calls, and `--wrangler`
  reading them: criteria 9 and 10); shem-cluster test/ticket68.ts
  (T68-CL1: 501, exit 5). Golem's check, shem-golem scripts/events.mjs
  (the router's 501 and gate, `--url` exit 5, `--golem` without a key
  exit 2, and `--golem` on a counter's agent printing its invoke and
  end: criteria 9 and 11), is written and typechecked, not run (no Golem
  servers in this session): it runs in a slot. Every other criterion
  holds, so the ticket is closed.
- 2026-12-17: decision 502: no log line per delivered call on Golem
  (each is an oplog entry in a never-deleted agent, growing with every
  request). `logEvents` and its call in `deliver` are removed. `shem
  events <actor> <key> --golem` now follows the actor's agent's oplog
  through `golem agent oplog` (decision 503 drops ticket 32's bounded
  oplog search, so the ordinary oplog API is used, an admin path):
  a first read for where it ends, then every 500 ms `--from` the entry
  after the last read; each `deliver` invocation's wire is an event, and
  each element or end it hands a caller that is no actor (a host call
  whose request carries the wire to an inbox), printed once the
  invocation is over (`oplogEvents`). An agent Golem does not have exits
  2. The brief's interim exit 5 was not needed. History follows: a
  `deliver`'s wire is its turn from its start (so the wires it sends are
  found without event lines), an event line an older deployment wrote
  is that same turn, and an end handed to an inbox is `external`.
  test/cli-events.ts EV11 checks `--golem` over a stand-in `golem`;
  scripts/events.mjs (`golem-events-golem`) on a Golem server, to run in
  a slot.
- 2026-12-17: scripts/events.mjs fixed after the first Golem run
  (ticket 65's Log): `golem-events-unsupported`'s 401 checks sent the
  token, so the router answered its 501; they now send none, on each
  scope. `golem-events-cli-url` and `golem-events-golem` run the core's
  bin (the follow bounded by its `--for 90s` and killed at 120 s); the
  counter has a key of its own (`run * 100 + 68`), not inspect.mjs's
  key never created.
