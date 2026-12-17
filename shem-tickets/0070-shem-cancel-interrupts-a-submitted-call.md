---
id: 70
title: "shem cancel interrupts a submitted call"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: "shem cancel and Invocation.cancel interrupt a submitted call through POST /<actor>/<key>/<method>/receipts/<handle>/cancel on every router (memory, SQLite, Cluster, Cloudflare, Golem with Shem's own interruption) and answer {cancelled, end}; Golem check written, to run in a slot"
closed_by: f6182a22
---

## Problem

A submitted call cannot be stopped from outside: its caller can interrupt it
only by attaching and then going away. Every platform can cancel (`temporal
workflow cancel`, `restate invocations cancel`, `dbos workflow cancel`, `golem
agent cancel-invocation`; research/shem-cli-landscape.md, Patterns 5). Shem
already models interruption.

## Expected

`shem cancel <receipt>` (a JSON word, `@file` or `@-`) interrupts the
submitted call as its caller would, waits for it to end, and prints
`{"cancelled": <bool>, "end": <end>}`: whether this cancel ended it, and its
end (`{"interrupted":true}`, or the end it had already reached), and exits 0
whenever the invocation has ended (decision 496). A route,
`POST /<actor>/<key>/<method>/receipts/<handle>/cancel`, serves it on every
router. `--yes` off a terminal, `--dry-run` to check without sending.

## Plan

- Semantics: unlike an attached caller going away (which ends only its
  own attachment), a cancel interrupts the invocation itself, which then
  ends interrupted for every attachment (README, Receipts). Write the
  law: after cancel, every attach answers interrupted unless the call
  had already ended.
- Each provider's attach machinery already ends attachments interrupted; add
  the interrupt by handle as a provider capability, offered to Effect code
  too (`Http.provider` sends the route).

## Done when

- The provider property suite gains cancel at every point of a call's life,
  with the outcome the interpreter predicts; test/cli.ts checks the command;
  guides/http.md documents the route.

## Spec

`shem cancel <receipt>` interrupts a submitted invocation from outside, as
its caller going away would, and prints how the invocation ended.

- **Forms.** `shem cancel <receipt>`, where the receipt is what `submit`
  printed: a JSON word, `@file` or `@-` (stdin), read exactly as `attach`
  reads it. Options: the inherited `--app`, `--url`, `-H`; `--yes`;
  `--dry-run`; `--target` (ticket 78) and `--provider` (ticket 57) once
  they land.
- **Route.** `POST /<actor>/<key>/<method>/receipts/<handle>/cancel`, no
  body, on every router (`Http.handler`, the Cluster runner, the Cloudflare
  Worker, Golem's router). It answers 200 once the invocation has ended,
  with `{"cancelled": <bool>, "end": <end>}`: `end` is the invocation's end
  as an attach's last line spells it (`{"interrupted":true}`,
  `{"result":...}`, `{"error":...}`, `{"defect":...}`), and `cancelled` is
  true when this request ended it, false when it had already ended. 400 for
  a key that does not decode, 404 for no such actor or method, 405 for not a
  `POST`, 401 or 403 from a verifier, as on the other routes.
- **Semantics.** The cancel interrupts the invocation itself, not one
  attachment: every attachment still waiting ends interrupted, and every
  later attach answers 409 at once (README, Receipts). An end reached
  before the interruption is its end, and the answer says so
  (`cancelled: false`). Cancel is idempotent: a second cancel answers
  `cancelled: false` with the end the first left. A handle never submitted
  answers `{"cancelled":false,"end":{"interrupted":true}}`, as attach
  answers it (the server cannot tell it from a call cut off). A streaming
  invocation's attachments see the elements already sent, then
  `{"interrupted":true}`. A receipt rebuilt with another method or actor
  type than its handle's ends interrupted, as attach treats it.
- **Waits.** The answer comes once the invocation has ended (its
  finalizers run, its end kept), so a later attach never sees it running.
  The wait is bounded by the implementation's own cleanup, which Shem does
  not cut short.
- **Output.** stdout is always `{"cancelled":<bool>,"end":<end>}`, one JSON
  object, indented on a terminal and compact in a pipe (a never-submitted
  handle: `{"cancelled":false,"end":{"interrupted":true}}`). When
  `cancelled` is false, stderr always gets `shem: the call had already
  ended; nothing was cancelled`. Errors on stderr as one JSON line or a
  `shem:` line. Output is JSON already, so there is no `--json`. A script
  that needs "did my cancel take" checks `shem cancel ... | jq -e
  .cancelled` (decision 496).
- **Exit codes** (decision 496). 0 the invocation has ended, whether this
  cancel ended it or not (read `cancelled`), with HTTP 200, for a call
  already ended and a handle never submitted too; 2 a usage mistake (no
  receipt, a receipt that is not one, a function's target, 400, 404, a
  refused confirmation); 3 no application answered; 4 not authorized; 5
  not supported here, should a provider answer 501 (exit 5, decisions
  496 and 501). Never 1: a cancel that finds the call ended with
  an error has done its job and says so on stdout, exit 0.
- **Confirmation.** On a terminal (stdin and stderr both TTYs) `cancel`
  asks `cancel counter create:7d7e... next c-8a2e...? [y/N]` on stderr;
  otherwise it needs `--yes` and refuses without it (exit 2, saying so).
  `--dry-run` decodes the receipt, checks its actor and method against the
  module when there is one, prints the request it would send
  (`{"dryRun":true,"route":"POST /counter/.../cancel"}`) and sends
  nothing (exit 0).
- **Providers.** One law on every provider: after cancel answers, every
  attach answers interrupted unless the invocation had already ended.
  - memory, in process: an invocation submitted by an earlier `shem`
    command ended with that process, so cancel finds nothing running and
    answers `cancelled: false` with an interrupted end; `shem` adds the
    memory note it prints for `create`, `submit` and `trigger`.
  - SQLite, in process: the invocation's record is in the store; a cancel
    keeps an interrupted end there, so no later process runs it.
  - `--url` and `shem serve` (ticket 56): the route, on whatever provider
    serves it; Cluster, Cloudflare and Golem through their routers.
  - Golem: through Shem's own interruption (the one an aborted attach
    already causes on Golem, README), not `golem agent cancel-invocation`,
    which drops only a queued call by idempotency key
    (research/shem-cli-landscape.md, Golem).
- **Refuses.** A function's target (functions have no receipts): exit 2.
  A `trigger`ed call (no handle) cannot be cancelled; a timed one is
  ticket 71's. A receipt and a target's words together. `--yes` and
  `--dry-run` together.
- **Authorization.** The route needs no verifier of its own: whoever holds
  a receipt can already interrupt its invocation by attaching and going
  away, so cancel adds no power. A router behind `Http.verified` verifies
  it as every route. (Inference: this rests on handles being unguessable;
  check that every provider's handles are random.)
- **Client API.** A provider capability to interrupt an invocation by
  handle, used by the route and offered to Effect code (`Http.provider`
  sends the route). Its name and module (`Invocation.cancel(D)(receipt)`,
  say) are for the ticket to settle.

Open questions:

- A terminate (no finalizers), as Temporal's and Restate's `kill` beside
  `cancel` (research/shem-cli-landscape.md, Patterns 5): left out; Shem's
  interruption runs finalizers by design.
- Cancelling by idempotency key, or every open invocation of an actor
  (Restate cancels by service, handler or key): left for ticket 67's
  listing to feed `cancel` instead.

## Use cases

- A developer submitted a long `harness prompt` and sees it go astray:
  `shem cancel @receipt.json --yes` stops it, and the terminal attached to
  it ends with `{"interrupted":true}`.
- A CI job submits a batch, keeping each receipt in a file, and on a
  failed gate cancels them all: `for r in receipts/*.json; do shem cancel
  "@$r" --yes; done`, exit 0 for each whatever its state.
- A script that must know its cancel took runs `shem cancel @r.json --yes |
  jq -e .cancelled`, which fails when the call had already ended.
- A coding agent testing durability submits a call, cancels it, and
  checks the law: `shem attach` answers `{"interrupted":true}` on every
  provider (`shem check`, ticket 74).
- An operator against a deployment cancels a runaway invocation found by
  `shem calls` (ticket 67) with `--url` and a token, after `--dry-run`
  shows the route.

## Help sketch

```text
DESCRIPTION
  interrupt a submitted call; print how it ended

USAGE
  shem cancel [flags] <receipt>

ARGUMENTS
  receipt string    the receipt submit printed: a JSON word, @file or @-

FLAGS
  --yes        cancel without asking (needed when not on a terminal)
  --dry-run    check the receipt and print the request; send nothing

INHERITED FLAGS
  --app module                  the application module
  --url base                    call a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

EXAMPLES
  # submit, then cancel it
  shem submit counter '{"start":0}' slow > r.json
  shem cancel @r.json --yes
  # {"cancelled":true,"end":{"interrupted":true}}

  # too late: it had ended (exit 0)
  shem cancel @r.json --yes
  # {"cancelled":false,"end":{"interrupted":true}}
  # stderr: shem: the call had already ended; nothing was cancelled

  # in a script: fail unless this cancel took
  shem cancel @r.json --yes | jq -e .cancelled
```

## Acceptance criteria

1. Given a submitted invocation still running, when `shem cancel <receipt>
   --yes` runs, then stdout is `{"cancelled":true,"end":{"interrupted":
   true}}`, the exit code is 0, and an attachment that was waiting ends
   `{"interrupted":true}` with exit 1.
2. After a cancel, `shem attach` of the same receipt answers
   `{"interrupted":true}` at once (exit 1), on memory (in one process),
   SQLite, Cluster, Cloudflare and Golem.
3. Given an invocation that ended with a result, the route answers 200,
   cancel prints `{"cancelled":false,"end":{"result":...}}`, prints `shem:
   the call had already ended; nothing was cancelled` on stderr, and exits
   0, and a later attach still answers the result. One that ended with an
   error prints its `{"error":...}` end and exits 0 too.
4. A second cancel of the same receipt answers `cancelled: false` with the
   end the first left, the same stderr line, exit 0.
5. A receipt whose handle was never submitted answers 200
   `{"cancelled":false,"end":{"interrupted":true}}`, the same stderr line,
   exit 0; `| jq -e .cancelled` exits non-zero for it.
6. A streaming invocation cancelled after two elements: its attachment
   prints the two elements on stdout, then `{"interrupted":true}` on
   stderr, exit 1.
7. Refusals exit 2 with one line on stderr: no receipt; a receipt that is
   not JSON or not a receipt; `fn/<name>`; a key that does not decode
   (400) or no such actor or method (404); no `--yes` when stdin is not a
   terminal; `--yes` with `--dry-run`.
8. `--url` unreachable exits 3; a verifier's 401 or 403 exits 4.
9. `--dry-run` prints the route it would send, sends no request (a test
   server sees none), and exits 0.
10. In process on memory, a receipt from an earlier command answers
    `cancelled: false` and the memory note is on stderr.
11. The provider property suite cancels at every point of a call's life
    (before its turn, mid-turn, mid-stream, parked on a request, after its
    end, across a restart) and the outcome is the interpreter's.
12. The route is on every router with the same statuses and words;
    guides/http.md, guides/cli.md and the guide's command-line section
    document it (with `| jq -e .cancelled`), and `shem cancel --help`
    matches the sketch.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected tightened: the output is
  `{"cancelled","end"}`, not a bare end, so a script can tell whether its
  cancel took.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-17: ticket 79 (shem output-schema) is in: add `cancel`'s outputs
  (`{"cancelled","end"}`, `End` from `$defs`) to `OUTPUTS` in
  `code/shem/src/shem/cli/outputs.ts` in the same commit that adds the command
  (its stdout's Schema, `stdoutJson`, its stderr, a `passthrough` or `prompt`
  where it has one), documented in guides/cli.md's Output reference and copied
  to the website (`npm run output-schema` in shem-website). The tests enforce
  it: root.ts's `commandNames` does not compile without the entry,
  test/cli-output.ts (OUT1) fails on a command in the tree without one, and
  the checker every CLI capture runs (test/cli-capture.ts) fails on a line its
  entry does not describe. Use the shared `--json` flag (`(yield* root).json`;
  effect/cli refuses a command's own `--json` beside it) and `say(kind, text)`
  (errors.ts) for its own stderr lines. A refusal where the provider cannot
  serve the command writes `Unsupported` (`$defs`, exit 5) and its `Message`
  kind `unsupported`; ticket 79's criterion 5 (the 501 and 403 refusals,
  validated) closes with these.
- 2026-12-17: the command must also add its line to Shem's skill,
  code/shem/skills/shem/SKILL.md (ticket 80), in the same commit:
  test/cli-skill.ts (SKILL2) fails when a command in the tree is not
  mentioned there as `shem <command>`, and SKILL3 runs every command line
  of its sh blocks against test/cli-app.ts with the exit code it states
  (exit 5's meaning joins the skill's exit codes with the first command
  that writes it).
- 2026-12-17: done on branch cli-inspection. The Effect API is
  `Invocation.cancel(D)(receipt)`, an Effect of `{ cancelled, end }`, `end`
  the JSON end the route answers (encoded values), so the API, the route
  and the CLI print one shape; the Provider SPI gained an optional
  `cancel`, and a provider without it dies with `Unsupported` (its router
  501). `cancelled` is true when the call had not ended at cancel's first
  look and its end is an interruption. Memory and SQLite read the client
  record and interrupt as a caller that goes away; Cluster reads
  `~callee`/`~call` and sends the callee its end; Cloudflare's object
  reads the receipt and stops the invocation; Golem's router (new
  `cancelRoute` and `cancelLook`, one dispatch line) reads the call's
  `ShemInbox` (a get of one known agent: nothing listed) and interrupts
  it in its actor, not `cancel-invocation`. Tests: test/cli-cancel.ts
  (CANCEL1-13, through `shem serve`, in process on SQLite and memory,
  `Http.handler`, `Http.provider`); test/properties/providers.ts cancels
  at every point of a call's life, each class on every run, on memory,
  SQLite with restarts and `Http.provider` (a mutant answering
  `cancelled: true` for an ended call fails it); shem-cluster
  test/ticket70.ts; shem-cloudflare test/ticket70-cancel.mjs; Golem
  scripts/cancel.mjs (in test.sh and parallel-names.txt) written, not
  run here (no Golem runs on this branch): criterion 2 on Golem, and the
  route there, are held for a slot. No MCP tool: ticket 62 names none.
- 2026-12-17: open points for the coordinator. (1) `shem cancel` with no
  receipt is effect/cli's refusal: `shem: Missing required argument:
  receipt`, then the usage pointer `shem: see 'shem cancel --help'`, as
  every command's missing argument is (the guide: "a mistake one line and
  where the usage is"); making the argument optional to print one line
  would change the help's usage to `[<receipt>]`, against the sketch.
  (2) A route 500 (the cancel failed) maps to exit 1 by the shared exit
  table. (3) Golem's `cancelLook` calls `ShemInbox.client.get` directly:
  once ticket 32's `helperCall` lands (branch chunking) it must go
  through `helperCall(helper.inbox, { handle })` (a comment marks it).
- 2026-12-17: decision 503 drops `helperCall`: the comment marking the
  cancel's inbox call for it is removed (a plain client is right). The
  static rules that remain: the receipt's handle comes from the caller,
  so the cancel route now asks the inbox only once Golem's metadata says
  it is there (`isThere`), and no longer deletes an inbox its look made:
  a handle never submitted answers `NOT_SUBMITTED` without any call, so
  no agent is named from an outside key and none deleted.
- 2026-12-17: the first Golem run's `golem-cancel-ended` got
  17975115132 for 17975115129: scripts/cancel.mjs's counter
  (`run * 10 + 7`) was inspect.mjs's counter too, three calls further
  on. It has a key of its own now (`run * 100 + 70`).
  `golem-cancel-cli-url` runs the core's bin (ticket 65's Log).
