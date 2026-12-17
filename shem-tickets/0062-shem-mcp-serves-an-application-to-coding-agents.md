---
id: 62
title: "shem mcp serves an application to coding agents over MCP"
state: closed
kind: feature
area: [core, docs]
assignee: agent (ticket 62 branch)
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: "shem mcp serves an application to coding agents over MCP: list, describe, the writes behind --allow-writes, and the inspection tools actors, inspect, calls and events, with or without a module"
closed_by: f6182a22
---

## Problem

Coding agents drive tools over MCP; Inngest, Convex (with production gating),
Encore, Rivet and Golem's server each ship an MCP server
(research/shem-cli-landscape.md, Patterns 10). Shem has `Mcp.serve` and JSON
Schemas for every target, but no command serves an application.

## Expected

`shem mcp` runs an MCP server on stdio over the application (in process,
`--provider`, or `--url`), with tools: `list`, `describe`, `call` (any method
or function, its argument validated by its Schema), `trigger`, `create`,
`submit`, `attach`, and the inspection tools as they land (`inspect`,
`actors`, `calls`, `events`). It is read-only unless `--allow-writes`:
without it, only `list`, `describe` and the inspection tools are offered.

## Plan

- Build on effect/ai's MCP server (`McpServer.layerStdio`, which `Mcp.serve`
  uses); each tool is one CLI command's route, its input schema fixed and
  its result the command's `--json` answer. Per-target tools (one per method
  and function, as `Mcp.serve` makes for functions) are an option to weigh
  (Open questions), not the default.
- Streaming calls return their elements and end as one result (MCP has no
  streams), bounded by `--max-elements`.
- Over `--url`, headers come from the module, `-H` or `--target`.
- Document how to add it to Claude Code and other MCP clients.

## Done when

- A test connects an MCP client to `shem mcp` and lists tools, calls a method
  and a function, and is refused a write without `--allow-writes`.
- The same test over `--url` against `Http.handler`, and on the Cloudflare
  and Golem providers' tests for one method call.
- Documented in guides/cli.md, with a configuration snippet.

## Spec

**Form.** `shem mcp [--allow-writes] [--max-elements <n>]`, with the shared
`--app`, `--url`, `-H` (and `--provider`, `--target` once tickets 57 and 78
land). It serves MCP over stdio until the client closes stdin.

**Where it runs.** In process, the module's Layer is built once, at start,
and lives until `shem mcp` ends: so on `ShemProvider.memory` what `create`,
`submit` and `trigger` leave lasts the session (unlike separate `shem`
commands), and timers fire while it runs. With `--url`, each tool is a
request to the deployment, its module optional: without one, `list` and
`describe` are not offered (no router lists an application's API,
decision 487) and the start line says so.

**Tools.** Each is one command; its result is that command's answer.

| Tool | Input | Offered |
| --- | --- | --- |
| `list` | `target?` | with a module |
| `describe` | `target`, `method?` | with a module |
| `call` | target fields, `argument?`, `elements?`, `idempotencyKey?` | writes |
| `trigger` | target fields, `argument?`, `at?`, `idempotencyKey?` | writes |
| `create` | `actor`, `argument?` | writes |
| `submit` | target fields, `argument?`, `idempotencyKey?` | writes |
| `attach` | `receipt` | writes |

The target fields name a method or a function, by form, never by
guessing: `function` (a name), or `actor`, `method` and exactly one of
`key` (the constructor's argument as JSON; `null` for a singleton) or `id`
(a key as Shem prints it, `create:...`). `at` is RFC 3339. Each tool's
`description` says what it does and its limits; read-only tools carry
MCP's `readOnlyHint`. Inspection tools (`inspect`, `actors`, `calls`)
join as tickets 65 to 67 land, each the command's `--json` answer; `events`
(ticket 68) returns what arrived within a bounded wait.

`attach` counts as a write: an attached request is the invocation's call,
and a client that goes away from it interrupts the invocation
(guides/http.md, Creating and receipts).

**Results.** `structuredContent` is the answer's JSON with its `status`
(the HTTP status, or none when nothing answered); the text content holds
the same, compact, for clients that read only text.

- Done: `{ "status": 200, "result": ... }`; a stream `{ "status": 200,
  "elements": [ ... ], "result": ... }`; `create` `{ "key": ... }`;
  `submit` the receipt; `trigger` `{ "status": 202 }` (with `at` echoed).
- Not done (`isError: true`): the wire's body as it is (`{"error": ...,
  "issues": [...]}`, `{"interrupted": true}`, `{"defect": ...}`) with its
  status, plus `hint`, the line `shem` gives on stderr (`counter has:
  next, add; did you mean next?`); `{"unreachable": "..."}` when `--url`
  cannot be reached or what answered is not Shem; 401 and 403 as the
  wire answers them.
- An inspection tool answered 403 (the router has no `inspection`
  verifier, decision 496) is a tool error saying "inspection is off on this
  server", with the status and the wire's body; a refused credential is
  401, as the wire says. A provider that cannot serve the tool's route
  answers 501: a tool error carrying its `error`, `unsupported` and
  `instead` (ticket 79). The server keeps running in both cases.
- Every call, trigger and submit result carries its `idempotencyKey`, so
  an agent can retry a call cut off as the same call.
- A stream past `--max-elements` (default 1000) stops being read, which
  interrupts the call as any caller going away does; the result is
  `{ "elements": [first n], "truncated": true }`, said in `call`'s
  description. A client's MCP cancellation interrupts the call the same
  way. `shem mcp` sets no deadline of its own, as no provider does.
- A receiving method takes `elements` (an array), sent as NDJSON element
  lines after the argument, the body then ended; `elements` on any other
  target is refused (`isError`, status 400 in Shem's words).

**Gating.** Shem does not know which methods only read, so every call is a
write. Without `--allow-writes`, write tools are not listed, and calling
one by name answers `isError` saying `--allow-writes` enables it.

**Output.** stdout carries MCP's JSON-RPC only, never anything else.
stderr: a start line (`shem: mcp: 2 actors, 4 functions, read-only (give
--allow-writes to call)`), `shem:` messages, and nothing per call.

**Exit codes.** 0 when the client closes stdin. 2 a usage mistake at start
(the flags, no module and no `--url`, a bad `--url`). 3 in process, the
application did not start (its Layer failed): said once, before serving.
130 on a signal. Per-call failures never end the server: they are tool
results.

**Providers.** Each tool is a route, so the tools answer alike on every
provider: memory, SQLite (in process or `--provider`), Cluster through a
runner's `Http.handler` (`--url`), the Cloudflare Worker and Golem's
router (`--url`, or `cloudflare-local`/`golem-local` with ticket 57). The
memory provider's limit (nothing outlives the process) holds for the
server's life, not per call; the start line notes it as `shem` does.

**Refuses.** `--allow-writes` is the only way to call; `--json`,
`--idempotency-key` and `--at` as flags (they are tool inputs);
`--max-elements` under 1.

**Open questions.**

- Per-target tools (`counter.add` with its own input schema) would put
  every Schema in `tools/list`, which agents read first; they also crowd
  an agent's context for a large application. Rivet's MCP keeps two
  generic tools (shem-cli-landscape.md, Rivet). A `--tools per-target`
  option, or a method annotation, is to weigh.
- A definition-level read-only mark (MCP's `readOnlyHint`) would let
  reads through without `--allow-writes`; Convex tiers production access
  (shem-cli-landscape.md, Convex). Not proposed here.
- An HTTP transport (`--port`), as Inngest's Dev Server and Golem's
  server offer (shem-cli-landscape.md): stdio first.
- `elements` for receiving methods goes beyond the command line, which
  cannot send them yet (guides/cli.md, Limits); if the CLI gains `@-`
  elements, they should match.

## Use cases

- A developer adds `shem mcp --allow-writes` to Claude Code, and the
  agent lists the application, describes `counter add`, and calls it
  while debugging a method.
- A coding agent investigating a production bug gets a read-only server
  over `--url` and `-H "Authorization: Bearer ..."` with the deployment's
  inspection token (decision 496): it can describe and inspect, and cannot
  call anything that changes state.
- An agent tests a change end to end in one session on memory: `create`,
  then `call` with the key, then `submit` and `attach`, all in one
  process, so nothing is lost between steps.
- An agent compares providers by running two servers, one in process and
  one with `--url` to a Cloudflare preview, and calling the same target
  on each.
- A CI job drives `shem mcp` with an MCP client library as a contract
  test of the tools an agent will see.

## Help sketch

```text
DESCRIPTION
  serve the application to coding agents over MCP (stdio): list,
  describe, and with --allow-writes call, trigger, create, submit and
  attach; read-only by default

USAGE
  shem mcp [flags]

FLAGS
  --allow-writes          offer call, trigger, create, submit and
                          attach (Shem cannot tell a read from a write)
  --max-elements n        stop reading a stream after n elements
                          (default 1000); the call is interrupted

INHERITED FLAGS
  --app module                  the application module (default:
                                $SHEM_APP, else "shem": {"app": ...}
                                in the nearest package.json)
  --url base                    serve a deployment's routes (default:
                                $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

GLOBAL FLAGS
  --help, -h       Show help information
  --version, -v    Show version information

$ claude mcp add shem -- npx shem mcp --allow-writes
$ shem mcp < /dev/null
shem: mcp: 2 actors, 4 functions, read-only (give --allow-writes to
call)
(exit 0 when stdin closes)

.mcp.json:
  { "mcpServers": { "shem": { "command": "npx",
      "args": ["shem", "mcp", "--app", "./dist/app.js"] } } }
```

The `claude mcp add` spelling and the `.mcp.json` shape are to be checked
against Claude Code's documentation when writing the guide.

## Acceptance criteria

1. An MCP client on `shem mcp` (test/cli-app.ts) lists exactly `list` and
   `describe`, both with `readOnlyHint`; with `--allow-writes`, all seven.
2. `call` with `actor: counter, key: {start: 0}, method: add,
   argument: {by: 2}` answers `{status: 200, result: 2, idempotencyKey}`.
3. `call` with `function: greet` answers its result; `function: countdown`
   answers its elements and result.
4. In one session on memory, `create` then `call` with the printed `id`
   answers (the actor outlives the tool call); `submit` then `attach`
   with its receipt answers the result.
5. Without `--allow-writes`, calling `call` by name answers `isError`
   naming the flag, and nothing runs (the actor's state is unchanged).
6. A target given both `key` and `id`, or neither, or `elements` for a
   method that does not receive: `isError`, status 400, Shem's words.
7. No such actor, method or function: `isError`, status 404, the wire's
   error and the `hint`.
8. A method that fails (`counter fail`): `isError`, status 422,
   `{error: "nope"}`; a defect, status 500.
9. `ticker count` with `to: 5` and `--max-elements 2`: two elements,
   `truncated: true`.
10. `counter feed` with `elements: [1, 2, 0]` answers its result.
11. A client cancellation of a running call interrupts it; the result
    (if sent) says `{interrupted: true}` with the idempotency key.
12. Over `--url` without a module: `list` and `describe` are absent and
    the start line says why; calls answer as in process. A dead `--url`:
    `isError` with `unreachable`, the server keeps running.
13. Over `--url` to a router without an `inspection` verifier, the
    `actors` tool answers `isError`, status 403, saying "inspection is off
    on this server"; with a refused credential, status 401; on a provider
    that cannot list, status 501 with `unsupported` and `instead`.
14. A module whose Layer fails (test/cli-app-broken.ts): one `shem:` line,
    exit 3, before any MCP message. No module and no `--url`: exit 2.
15. Nothing but JSON-RPC is ever written to stdout (checked over a whole
    session, including errors).
16. Closing stdin exits 0 and closes the Layer's scope.
17. One method call passes over `--url` against the Cloudflare Worker
    (Miniflare) and Golem's router in their providers' tests.
18. guides/cli.md documents `shem mcp`, its tools and results, gating,
    the stream bound, and a configuration snippet.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: Expected adds `trigger` and `create` (each a route the CLI
  has); Plan names generic tools over effect/ai's MCP server, per-target
  tools an open question; Done when adds `--url` and provider runs.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-16: built `shem mcp` (`cli/mcp.ts`) on Effect AI's
  `McpServer.layerStdio`: the seven generic tools (per-target tools left
  to the open question), each tool's input an Effect Schema whose JSON
  Schema is `internal/openapi.ts`'s `jsonSchemaOf` (closed:
  `additionalProperties: false`, an unknown field a 400), `list` and
  `describe` answering as `list --json` and `describe --json` (their
  code reused), requests over `--url` through `transport.ts`'s `sent`
  (split out of `exchange`, shared). The write tools are always
  registered and a global visibility gate leaves them out of
  `tools/list` without `--allow-writes`, so one called by name answers
  the tool error the Spec asks for, not MCP's "not found". Tested in
  `shem/test/cli-mcp.ts` (MCP1 to MCP9, a real stdio client on
  `bin/shem.mjs`, in process and over `--url` to `shem serve`) and on
  Miniflare (`shem-cloudflare/test/ticket62-mcp.mjs`).
- 2026-12-16: choices where the Spec left room: `submit` answers
  `{"status":202,"receipt":{...},"idempotencyKey":...}` (the receipt
  nested, so it is what `attach` takes, without the status and key);
  `attach` takes the receipt as an object or its JSON text, and answers
  without an `idempotencyKey` (the receipt carries none); a stream's
  answer lists `elements` unless the module says the target does not
  stream (a receiving method's answer is then `{status, result}`); a
  truncated stream is done, not an error (`{"status":200,"elements":
  [...],"truncated":true}`); `list` and `describe` on no such target
  answer `isError` with status 404, the error and the `hint`, as the
  calls do; a write refused for want of `--allow-writes` has no status
  (nothing answered). A call that fails carries its key; a cancelled
  call sends no result (MCP drops a cancelled request's answer), so
  criterion 11's "if sent" holds by the call's interruption alone,
  which the test sees. The start line, as sketched, adds a `shem: note:`
  line on `ShemProvider.memory`, as the other commands say it.
- 2026-12-16: deferred: criterion 13 and the inspection tools
  (`inspect`, `actors`, `calls`, `events`), whose routes come with
  tickets 65 to 68 (none exists yet, nor `Http.handler`'s `inspection`
  verifier); criterion 17's Golem half, a method call over `--url`
  against Golem's router in shem-golem's tests (not run in this session:
  Golem servers are scheduled by the coordinator); and `--provider` and
  `--target`'s provider forms, with tickets 57 and 78. So the ticket
  stays in progress.
- 2026-12-17: the Claude Code lines checked against Claude Code's MCP
  documentation (code.claude.com/docs/en/mcp) and `claude mcp add
  --help`: `claude mcp add shem -- npx shem mcp …` (stdio is the default
  transport; arguments after `--` reach the server unchanged) and the
  `.mcp.json` shape (`mcpServers`, `command`, `args`; `type` is needed
  only for a `url` entry) are as documented.
- 2026-12-17: criterion 17's Golem half written, not yet run (Golem
  servers are scheduled by the coordinator): `shem-golem`'s
  `scripts/mcp-url.mjs`, run by `test.sh` after `doctor-url` in the
  shared checks (S7), ok name `mcp-url`. `shem mcp --url <router>
  --allow-writes` with no module (as on Miniflare): `initialize`,
  `tools/list` (the five write tools), then `call` of the counter's `add`
  (`by: 2`) answering `{status: 200, result, idempotencyKey}`, the
  counter's `next` over HTTP before and after showing it ran once;
  stdout JSON-RPC only, exit 0 on stdin's close, the child killed on
  every exit path. Checked without Golem against `shem serve` of
  `test/cli-app.ts` (the same counter) on memory behind a proxy serving
  it under `/shem`: passing.
- 2026-12-16: ticket 57: in process, `shem mcp` runs a module without
  its provider on the one `--provider` chooses (memory by default).
- 2026-12-17: verified on Golem by the coordinator (S7 of shem-golem's
  test:parallel at 78608691, 151 ok): `mcp-url` passes, so
  criterion 17's Golem half holds; criterion 13 still waits on 65 to 68.
- 2026-12-17: the `actors` inspection tool is in, with ticket 65 (branch
  `cli-inspection`): read-only, offered with or without a module, the
  route's `--json` answer; 403 a tool error saying inspection is off,
  401 as the wire says, 501 with `unsupported` and `instead`
  (test/cli-mcp.ts, MCP10). Criterion 13 holds for `actors`; `inspect`,
  `calls` and `events` still wait on tickets 66 to 68.
- 2026-12-17: the `inspect` inspection tool is in, with ticket 66 (branch
  `cli-inspection`): read-only, offered with or without a module,
  `actor` and `key` or `id`, the route's `--json` answer; a key never
  created 404 and made no actor; 403 a tool error saying inspection is
  off (test/cli-mcp.ts, MCP11). Criterion 13 holds for `actors` and
  `inspect`; `calls` and `events` still wait on tickets 67 and 68.
- 2026-12-17: the `calls` (ticket 67, MCP12) and `events` (ticket 68,
  MCP13) inspection tools are in, on branch `cli-inspection`: `events`
  is read-only, offered with or without a module, takes `actor`, `key`
  or `id`, `wait` (seconds, default 5, at most 60) and `limit`, and
  answers `{status, events, waited}`; 403 is a tool error saying
  inspection is off. Criterion 13 now holds for every inspection tool,
  and every criterion holds, so the ticket is closed.
