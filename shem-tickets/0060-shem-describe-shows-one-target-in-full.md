---
id: 60
title: "shem describe shows one target in full"
state: closed
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: fixed
closed_by: 1423ea92
---

## Problem

`shem list` names targets with brief signatures; to make a valid call an agent
still reads the source. Schema descriptions and annotations, an example
argument and the exact command line are nowhere in one place
(research/shem-cli-roadmap.md).

## Expected

`shem describe <target>` (`<actor>`, `<actor> <method>` or `fn/<name>`) prints
the target's signature; each Schema (argument, result, emits, receives, error,
and an actor's constructor) briefly, as `list` writes it, with its description
and annotations; an example argument generated from the Schema; and the `shem
call` and `curl` lines for it. `--json` gives the same as one document, each
Schema there as its full JSON Schema. It reads the module and never builds
its Layer or sends a request.

## Plan

- Examples from Effect Schema's arbitrary with a fixed seed (stable output),
  preferring a Schema's `examples` annotation when given.
- The curl line uses `$SHEM_URL` and the route's path (guides/http.md).
- Shares rendering with `list`.

## Done when

- test/cli.ts checks describe for a method, a streaming method, a function and
  an actor (constructor and methods), human and `--json`, and that the printed
  example argument decodes and the printed `shem call` line succeeds.
- Documented in guides/cli.md.

## Spec

**Forms.**

- `shem describe <actor>`: the actor's constructor (its key's type and an
  example key), then each of its methods in full, in definition order.
- `shem describe <actor> <method>`: one method in full.
- `shem describe fn/<name>`: one function in full.

No key is given: `describe` is about definitions, not about one actor. A
word after `fn/<name>`, or a third word, is a usage mistake.

**What "in full" holds**, for a method or function:

- its description (the definition's `description`), and its `meta` where
  that is JSON (a function in it is left out);
- each part it declares, argument, result, emits, receives and error,
  briefly as `list` writes it, with the part's Schema annotations: title,
  description, examples and default;
- whether it streams (emits), receives, and can be triggered (neither);
- an example argument: the Schema's first `examples` annotation that
  encodes, else a small value generated from the Schema with a fixed
  seed, so the same definitions print the same example every time; shown
  as its JSON encoding, and only if it decodes again;
- for an actor's method, an example key: the constructor's example by
  the same rule, as JSON (`null` for a singleton);
- the lines that call it with those examples: `shem call` (a JSON word
  for the argument, quoted for a POSIX shell), `shem trigger` when it can
  be triggered, and `curl` with the route's exact path (the key as
  `keySegment` writes it) against `$SHEM_URL`, or against `--url` when
  given. A receiving method gets no `shem call` line (the command line
  cannot send elements, guides/cli.md, Limits); its `curl` line sends an
  NDJSON body through `printf`.

For an actor, the constructor's part adds its `shem create` line.

**Output.** stdout: the description, as text, or with `--json` one JSON
document (indented on a terminal, compact in a pipe, as `list --json`):

```json
{ "kind": "method", "actor": "counter", "name": "add",
  "description": "...", "argument": { "type": "object", "...": "..." },
  "result": { "type": "number" }, "streams": false, "receives": false,
  "triggers": true,
  "example": { "key": { "start": 0 }, "argument": { "by": 2 } },
  "commands": { "call": "shem call counter ...", "trigger": "...",
    "curl": "curl -X POST ..." } }
```

A part not declared is left out, as `list --json` leaves it out; an actor
is `{ "kind": "actor", "name", "description", "key", "example",
"commands": { "create" }, "methods": [ ... ] }`, each method as above; a
function is `"kind": "function"`. Each Schema is its JSON Schema, the
JSON the wire carries, as `list --json` prints it. When no example can be
made (a Schema with no generator, or one whose filters reject every
value tried), `example` lacks that part, the lines show `<argument>` in
its place, and the text says why.

stderr: mistakes, as one `shem:` line; a target that is not there as the
wire's words (`{"error":"no actor \"nosuch\""}`), then the hint line
`list` gives (`shem: counter has: next, add, ...; did you mean next?`).

**Exit codes.** 0 described. 2 a usage mistake: no module (naming
`--app`, `$SHEM_APP` and package.json, as `list` does), a module that
does not load or is not `Cli.app`, no such actor, method or function, or
extra words. 1, 3 and 4 do not occur: nothing is called.

**Providers.** The same on every provider: `describe` reads definitions
only, so memory, SQLite, Cluster, Cloudflare and Golem modules describe
alike, in process or with `--url`. It needs a module Node can load; a
Worker-only or Golem-only entry that Node cannot import is not one (the
provider-less `Cli.app` of ticket 57 is the portable form). With `--url`
and no module it is a usage mistake, as `list` is: no router lists an
application's API to anonymous callers (decision 487).

**Refuses.** A key in the target (`shem describe counter null add`);
`--idempotency-key`, `--at`, `-H` (nothing is sent; `-H` without `--url`
is already a mistake).

**Open questions.**

- An admin-gated introspection route (the verifier ticket 65 settles)
  would let `describe` and `list` work against a deployment without its
  module; not proposed here.
- Whether the `shem call` line should use pairs (`by:=2`) when the
  example is a flat object, as people type it; the JSON word is always
  valid, so it is the default here (**inference**: agents copy lines
  verbatim, so validity matters more than looks).
- A generated example satisfies the Schema, not the implementation's
  preconditions (say, a key that must exist); the docs should say so.

## Use cases

- A developer about to call `counter add` for the first time runs `shem
  describe counter add` and pastes the printed `shem call` line.
- A coding agent runs `shem describe fn/price --json`, reads the
  argument's JSON Schema and example, and makes a valid call first time
  instead of reading the source.
- A script in CI runs every printed `commands.call` from `shem describe
  <actor> --json` against a fresh `shem serve` (ticket 56) as a smoke
  test.
- A developer writing a client in another language copies the `curl`
  line to see the exact path, key encoding and body.
- A reviewer checks that a method's Schema annotations (description,
  examples) say what the method needs, from the output, not the code.

## Help sketch

```text
DESCRIPTION
  describe an actor, one of its methods, or a function in full: each
  Schema with its annotations, an example argument, and the shem call
  and curl lines that call it

USAGE
  shem describe [flags] <target> [<method>]

ARGUMENTS
  target string    an actor (its constructor and every method), or
                   fn/<name>, a function
  method string    one of the actor's methods (optional)

FLAGS
  --json    one JSON document, each Schema as its JSON Schema

INHERITED FLAGS
  --app module                  the application module (default:
                                $SHEM_APP, else "shem": {"app": ...}
                                in the nearest package.json)
  --url base                    use this URL in the curl lines
                                (default: $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

GLOBAL FLAGS
  --help, -h       Show help information
  --version, -v    Show version information

$ shem describe counter add
counter add { by: number } -> number
  can be triggered
  key       { start: number }   example {"start":0}
  argument  { by: number }      example {"by":2}
  call      shem call counter '{"start":0}' add '{"by":2}'
  trigger   shem trigger counter '{"start":0}' add '{"by":2}'
  curl      curl -X POST \
              "$SHEM_URL/counter/arg%3A%7B%22start%22%3A0%7D/add" \
              -H 'content-type: application/json' -d '{"by":2}'

$ shem describe fn/countdown --json | jq -c .example
{"argument":{"from":3}}

$ shem describe counter nxt
{"error":"counter has no method \"nxt\""}
shem: counter has: next, add, fail, reset, feed; did you mean next?
(exit 2)
```

## Acceptance criteria

1. Given test/cli-app.ts, `shem describe counter add` exits 0 and prints
   the signature, the example key and argument, and `call`, `trigger` and
   `curl` lines; running the printed `shem call` line exits 0.
2. `shem describe ticker count` says it streams, has no `trigger` line,
   and its `shem call` line prints elements then a result.
3. `shem describe counter feed` says it receives, prints no `shem call`
   line, and its `curl` line, sent to the app's `Http.handler` in a test
   server, answers a result.
4. `shem describe counter` prints the constructor with a `shem create`
   line, then every method in definition order.
5. `shem describe fn/greet` and `shem describe fn/double` print a
   function's parts; `double`'s example is a number.
6. A singleton's example key is `null` (`shem describe ticker count`).
7. A Schema with an `examples` annotation shows that example, not a
   generated one; two runs print byte-identical output.
8. Every printed example argument decodes with its Schema (checked for
   each method and function of test/cli-app.ts).
9. A Schema with no generator prints `<argument>` and a reason, exit 0.
10. `--json` prints one document whose Schemas equal `list --json`'s for
    the same target, and whose `commands` equal the text's lines.
11. No such actor, method or function: the wire's `error` line and the
    hint on stderr, nothing on stdout, exit 2.
12. No module, a module that does not load, or not `Cli.app`: one
    `shem:` line, exit 2. With `--url` and no module: exit 2, saying a
    deployment has no listing route.
13. `--url https://x.example` puts that base in the `curl` lines and sends
    no request (a test server sees none).
14. `describe` never builds the Layer: `shem describe fn/ping` on
    test/cli-app-broken.ts (whose Layer fails) exits 0.
15. guides/cli.md documents `describe`, its example rule, and that an
    example satisfies the Schema, not the implementation.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: Expected tightened with the spec: the text shows Schemas
  briefly, as `list` does, `--json` in full; nothing is built or sent.
- 2026-12-16: built (`src/shem/cli/describe.ts`, sharing `list.ts`'s
  rendering; test/cli.ts CLI16 checks every acceptance criterion, with
  test/cli-app-describe.ts for annotations, `meta`, a Schema with no
  generator and one whose filter rejects every value). Choices and
  adjustments:
  - A generated example is the smallest value Effect's arbitrary gives
    (`Arbitrary.checkEffect` with seed 60, shrunk) that encodes and
    decodes again: `{"by":0}`, `{"name":""}`, `0`; the sketch's
    `{"by":2}` was illustrative. Filters that reject every value
    (`Exhausted`) and a Schema with no generator (derivation throws) say
    so on the argument's line.
  - test/cli-app.ts's `ticker count` argument gains an `examples`
    annotation (`{"to":2}`), so its printed call line prints elements
    before its result (criterion 2); the generated `{"to":0}` would
    print the result only.
  - `--json` has no boolean `receives`: it would collide with the
    `receives` Schema, which `list --json` writes under that name
    (criterion 10); whether a method receives is that Schema's presence.
    `streams` and `triggers` are kept. A receiving method's `example`
    adds `element`, the element its `curl` line sends.
  - The `curl` line is one line in the text, as in `commands` (the
    sketch wrapped it), so the text's lines equal the JSON's.
  - The method word is variadic in the usage (`[<method...>]`), so a key
    in the target and extra words get `describe`'s own messages, not
    effect/cli's.
  - The `shem` lines carry no `--url`; only the `curl` lines take the
    base. `$SHEM_URL` set in the environment is read as `--url` is (its
    fallback), so the curl lines then name its value.
  - Annotation lines show each part's own Schema annotations (the top
    of the part); a field's annotations are in `--json`'s JSON Schema.
    An actor's JSON `meta` is shown too.
  - Open questions: the `shem call` line uses a JSON word (the ticket's
    default); the docs say an example satisfies the Schema, not the
    implementation; the introspection route stays with ticket 65.
  - Deferred to other tickets: describing a provider-less `Cli.app`
    (ticket 57) and over an inspection route (65); `describe` is checked
    on memory modules here, and reads definitions only on every
    provider.
