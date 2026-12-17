---
id: 79
title: "Every shem command's JSON output is documented, with a schema"
state: open
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495, 496, 501]
resolution: null
closed_by: null
---

## Problem

Agents parse `shem`'s output. Most of it is JSON already, but its shapes are
documented only by example; Golem documents each output type's JSON Schema
(`golem output-schema`; research/shem-cli-landscape.md).

## Expected

Every command has a `--json` form (where its default is not JSON already), the
shapes are stable and documented, and `shem output-schema [command]` prints
their JSON Schemas. With `--json`, Shem's own stderr messages (`shem: ...`)
are JSON lines too.

## Plan

- Inventory every command's outputs (answers, receipts, list, describe,
  doctor, serve's start line, errors on stderr) and write Schemas for them in
  Cli.ts; test outputs against them.

## Done when

- test/cli.ts validates each command's output against its schema; documented.

## Spec

Every line `shem` writes is one of a closed set of documented shapes,
each with a JSON Schema that `shem output-schema` prints and the website
publishes. A shape, once documented, changes only by adding optional
fields; anything else is a breaking change logged as a decision.

What has a shape:

- **Answers on stdout.** These are the wire's bodies, unchanged: a
  call's result; a stream's `{"element":…}` lines then `{"result":…}`;
  `create`'s `{"key":…}`; `submit`'s receipt `{"actor":{"actor":…,
  "key":…},"method":…,"handle":…}`; `trigger`'s `null`. The result's own
  schema is the target's (from `list --json` or `describe`, ticket 60);
  `output-schema` gives the envelope with the result left open (`{}`),
  and says where the target's schema comes from.
- **Ends on stderr.** The wire's other ends, one line each:
  `{"error":…,"issues"?:[{"message":…,"path":[…]}]}`,
  `{"interrupted":true}`, `{"defect":…,"unavailable"?:{"kind":…,
  "name":…,"reason":…,"ran":…}}`, as guides/http.md documents them.
- **Refusals of the inspection and capability routes** (decision 496),
  on stderr, each with its exit code in the schema's description:
  - not supported here (HTTP 501, `Cache-Control: no-store`; exit 5):
    `{"error":…,"unsupported":…,"instead":…}`, pinned here: `error` the
    reason in words; `unsupported` the command the provider cannot serve,
    as typed (`actors`, `calls`, `events`, `history`); `instead` what to
    use instead, as a command or flag (`shem inspect`, `--wrangler`,
    `--golem`, or the host option to set, such as `cleanup`). The same
    shape in process, where the CLI knows the provider without HTTP.
    (Exit 5: decisions 496 and 501.)
  - inspection off (HTTP 403; exit 4): `{"error":"inspection is not
    enabled on this server"}`; a refused credential (HTTP 401; exit 4):
    `{"error":…}`.
- **Command documents on stdout.** `list --json` (actors with `key` and
  `methods`, functions with their signature, each Schema as JSON
  Schema); and, as their tickets land, `describe`, `doctor --json`,
  `serve --json`'s start line, `inspect`, `actors`, `calls`, `events`
  lines, `cancel`'s `{"cancelled":<bool>,"end":<End>}` (ticket 70),
  `deploy … --json`, `deployments --json`, `rollback --json`, and
  `--version --json` (`{"version":…}`).
- **Shem's own messages on stderr.** Today free text after `shem:`.
  With `--json` given to any command, each becomes one JSON line,
  `{"shem":"<the same text>","kind":…}`, with `kind` one of `mistake`
  (exit 2), `hint` (what the application has, a did-you-mean), `note`
  (such as the memory provider's), `cut-off` (with `idempotencyKey`),
  `unreachable`, `not-started`, `not-shem`, `unexpected`, and the
  progress kinds deploy adds (`step`), and `unsupported` (exit 5, for a
  501, an in-process refusal of the same kind, or a Shem 405 answering an
  inspection `GET`, saying the deployment may run an older Shem). The
  key `shem` never appears in a wire body's end, so a reader tells
  Shem's lines from the application's by it.

Every command has a `--json` form where its default output is not JSON
already: `list` (exists), `doctor`, `serve`'s start line, `deploy`,
`deployments`, `--version`. For `call`, `trigger`, `submit`, `attach`
and `create`, stdout is JSON already and `--json` changes only Shem's
own stderr lines. `--help` stays text.

`shem output-schema`:

- `shem output-schema` prints one JSON document: `{"$schema":
  "https://json-schema.org/draft/2020-12/schema","$defs":{…},
  "commands":{"call":{"stdout":…,"stderr":…},…}}`, every command's
  outputs referring to the shared `$defs` (`Receipt`, `End`, `Issue`,
  `Unavailable`, `Unsupported`, `Message`, …).
- `shem output-schema <command>` prints that command's
  `{"stdout":…,"stderr":…,"$defs":…}`; for a command with
  subcommand-like words (`deploy cloudflare`), the words as typed.
- `shem output-schema --list` prints the commands it knows, one per line
  (`--json`: an array).
- It reads no module and calls nothing: it describes `shem`, not an
  application, so it works anywhere `shem` is installed.

Exit codes: `output-schema` exits 0, or 2 for an unknown command. The
shapes themselves do not change any command's exit codes; each error
shape's schema names the exit it goes with, from the table of decision
496: 0 done, 1 the call failed, 2 a usage mistake, 3 no application
answered, 4 not authorized (401, 403), 5 not supported here (501), 130 a
signal.

Per provider and mode: the shapes are the same in process, with `--url`,
against `serve`, and on every provider, because the answers and ends are
the wire's and every Shem router sends the same bodies (decision 487).
A difference between providers in a body is a bug, which the
validation tests below catch.

Refuses: an unknown command (exit 2, naming the known ones).

Open questions:

- The `kind` names and whether `--json` should be a global flag or each
  command's. **Inference:** global, since it changes stderr for every
  command alike.
- Whether `output-schema call <target>` should fill in the result's
  schema from the module (merging `describe`). Left out: `describe`
  already gives it, and `output-schema` stays module-free.
- Golem's outputs carry a top-level `$type`
  (research/shem-cli-landscape.md, Golem). Shem's answers are the wire's
  bodies, and adding a field would change them, so no `$type`; command
  documents are told apart by the command that printed them.

## Use cases

- A coding agent runs `shem output-schema call` once and then parses
  every `shem call` it runs, telling a result from an error and a
  defect without guessing.
- A script runs `shem call … --json 2>err.ndjson` and reads `kind`
  from each stderr line to tell a usage mistake from a cut-off call it
  should retry with the printed idempotency key.
- A CI job validates `shem deploy cloudflare --json`'s output against
  `shem output-schema deploy cloudflare` before reading `.url`.
- A maintainer changing an output shape sees test/cli.ts fail until the
  schema and its documentation change with it.

## Help sketch

```text
DESCRIPTION
  print the JSON Schemas of shem's own output: every command's stdout
  and stderr lines

USAGE
  shem output-schema [flags] [<command>]

ARGUMENTS
  command string    a command, as typed (call, list, deploy cloudflare);
                    default: every command, in one document

FLAGS
  --list            print the commands it knows, one per line
  --json            with --list, print them as a JSON array

EXAMPLES
  # one command's outputs
  shem output-schema submit
  {
    "stdout": { "$ref": "#/$defs/Receipt" },
    "stderr": { "oneOf": [ { "$ref": "#/$defs/End" },
                           { "$ref": "#/$defs/Message" } ] },
    "$defs": { ... }
  }

  # Shem's messages as JSON
  shem call counter alice next --json
  {"shem":"the key \"alice\" is none of: ...","kind":"mistake"}
```

## Acceptance criteria

1. `shem output-schema` prints one JSON Schema 2020-12 document covering
   every command in `shem --help`; `shem output-schema --list` names
   exactly those commands.
2. For every command, test/cli.ts runs its existing cases (results,
   streams, receipts, keys, `null`, every error, interruption and defect
   end, every exit code) and validates each stdout and stderr line
   against `shem output-schema <command>`; a line that matches no shape
   fails the test.
3. The same validation runs against a `--url` deployment of the test app
   (and, in the providers' suites, against the Cloudflare Worker on
   Miniflare and the Golem router), so a body that differs by provider
   fails.
4. With `--json`, every `shem:` line of the existing tests is instead one
   JSON line with `shem` and `kind`, and the text in `shem` is the line's
   text; without `--json`, stderr is as today.
5. A 501 from every router that cannot serve a command (and the same
   refusal in process) validates against `Unsupported`, with `error`,
   `unsupported` and `instead` present, and its command exits 5; a 403
   with inspection off validates against the error shape and exits 4.
6. `list`, `doctor`, `serve`, `deploy`, `deployments`, `rollback` and
   `--version` each print one JSON document with `--json`, valid against
   its schema, as each lands.
7. `shem output-schema nosuch` exits 2 and names the known commands.
8. `output-schema` runs with no module found and no `--url`, and reads
   neither.
9. guides/cli.md has an Output reference section listing every shape
   with an example, and the website serves the full schema document as a
   file (for example `/shem/schema/shem-output.json`), checked by the
   website's build to equal `shem output-schema`'s output.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
  Expected now covers Shem's own stderr messages under `--json`.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
