---
id: 79
title: "Every shem command's JSON output is documented, with a schema"
state: closed
kind: feature
area: [core, docs]
assignee: agent (ticket 79)
created: 2026-12-16
updated: 2026-12-20
decisions: [495, 496, 501]
resolution: fixed
closed_by: 25578a9c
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
- 2026-12-17: built. Every command's stdout and stderr lines are Effect
  Schemas in code/shem/src/shem/cli/outputs.ts (OUTPUTS, by the words that
  name a command: `deploy cloudflare` a subcommand's), shared shapes under
  `$defs` (Receipt, End, Error, Issue, Interrupted, Defect, Unavailable,
  Unsupported, Message, Element, StreamResult, the command documents). `shem
  output-schema [command...]` (cli/output-schema.ts) prints them as one JSON
  Schema 2020-12 document, or one command's entry with the `$defs`, or
  `--list` the commands (`--json`: an array); an unknown command exits 2
  naming the known ones; it reads no module and calls nothing.
  `Cli.outputSchema()` gives the document. The website serves it at
  /shem/schema/shem-output.json (shem-website/public/schema/shem-output.json,
  `npm run output-schema` rewrites it), and guides/cli.md has an Output
  reference section; the guide's The command line says it too.
- 2026-12-17: enforced for commands to come. root.ts's `commandNames` is typed
  so a command in `commands` without an entry does not compile;
  test/cli-output.ts (OUT1) fails when any command in the tree (subcommands
  included) has no entry; test/properties/output-check.ts checks every stdout
  and stderr line of a run against its command's entry, and
  test/cli-capture.ts runs it on every capture of every CLI suite (and
  test/cli.ts on its spawned runs, cli-serve and cli-dev on their servers'
  lines), so a line no shape describes fails the suite that wrote it
  (criterion 2). It is exported as `shem/test-properties/outputs`:
  shem-cloudflare's test/cli-local.mjs checks each run on Miniflare with it,
  and shem-golem's scripts/doctor-url.mjs has an `output-url` check (call,
  create, submit | attach, trigger, a 400 and a 404 with --url against the
  Golem router, with and without --json; criterion 3), written but not yet run
  (no Golem slot this session). Tickets 65 to 71, 76 and 77 have a Log line
  saying each must add its entry, which these tests enforce.
- 2026-12-17: adjustment: `--json` is a shared flag of the root (shared.ts),
  as the open question inferred: effect/cli refuses a flag of the same name on
  a command beside the root's (DuplicateOption), so list, describe, try,
  check, targets, serve, dev, init, doctor and deploy cloudflare lost their
  own `--json` and read the root's; completion and mcp now take it (their
  tests asserted it refused, exit 2: changed, COMP5's name with it). A
  command's help lists it among the inherited flags; targets' help gives its
  `--json` as an example.
- 2026-12-17: open-question choices: the kinds are the spec's (`mistake`,
  `hint`, `note`, `cut-off`, `unreachable`, `not-started`, `not-shem`,
  `unexpected`, `step`, `unsupported`) plus `failed` (a command's own work
  failed: exit 1, 4 for Wrangler not signed in), as the spec's list had no
  kind for those; warnings are `note` (their text keeps `warning:`), and
  serve's, dev's and restart's progress lines are `step`. `output-schema call
  <target>` does not merge describe's Schema; no `$type`. Each of Shem's lines
  goes through `say(kind, text)` (errors.ts); a version serve or dev starts
  learns --json from `$SHEM_JSON_MESSAGES` (internal), so its lines are JSON
  too. `--version --json` prints `{"version"}` (the document's `version`
  entry).
- 2026-12-17: adjustment: an entry holds, beside `stdout` and `stderr`,
  `stdoutJson` (`always`, `--json`, `never`: text stdout is not validated),
  `passthrough` (another program's lines stderr carries: Wrangler's, the
  application's own printing in serve and dev, the MCP server's logs),
  `prompt` (try's and deploy's `[y/N]` question) and `textWith`
  (output-schema's `--list`, text unless --json). `--list` names the
  subcommand words too (`deploy cloudflare`), so it equals the tree's
  commands, not only shem --help's top level.
- 2026-12-17: adjustment: criterion 4 is tested by OUT3, which runs
  representative cases of each kind the in-process suites reach (mistake,
  hint, note, unreachable, not-shem, cut-off) with and without --json and
  compares text and kind line by line, and by the checker, which refuses a
  `shem:` line in every run of every suite given --json (dev's and serve's
  included); the existing tests are not each run twice.
- 2026-12-17: adjustment: criterion 9's build check (shem-website's prebuild,
  scripts/output-schema.mjs) compares the copy with `shem output-schema` when
  ../shem is built; Pages' CI builds the site alone, so there it checks only
  that the copy is the document's shape, and the core's test (OUT8) holds the
  copy equal on every core test run.
- 2026-12-17: remaining, held with the commands: criterion 5 (a 501 from every
  router that cannot serve an inspection command, and the in-process refusal,
  validated against `Unsupported` with exit 5; a 403 with inspection off, exit
  4), which needs the inspection routes of tickets 65 to 71 (`Unsupported` and
  the kind `unsupported` are defined; `exitOf` maps no status to 5 yet);
  criterion 6 for `deployments` and `rollback` (ticket 77; and `deploy golem`,
  76); and criterion 3's Golem part, run once a Golem slot is free
  (`SHEM_GOLEM_SERVERS`, doctor-url's part).
- 2026-12-17: verified on Golem by the coordinator (S7 of shem-golem's
  test:parallel on main with this ticket, 153 ok): `output-url` passes.
  Criteria 5 and 6 still wait on the held commands (65 to 71, 76, 77).
- 2026-12-17: criterion 5 in part, with ticket 65 (branch
  `cli-inspection`): `actors`'s entry, and its 501 (exit 5) and 403
  (exit 4) answers validated by the checker (test/cli-actors.ts, ACT11);
  `exitOf` maps 501 to 5. The other inspection commands come with
  tickets 66 to 71.
- 2026-12-17: criterion 5 further, with ticket 66 (branch
  `cli-inspection`): `inspect`'s entry (`--json` the `Inspected`
  document, `--state` the state's JSON, text otherwise), its 403 and 401
  (exit 4) and Shem 405 (exit 5) answers validated by the checker
  (test/cli-inspect.ts, IN9). The other inspection commands come with
  tickets 67 to 71.
- 2026-12-18: criterion 5 met. Tickets 67 to 71 landed, and each of
  their commands' 501 (exit 5) and 403 (exit 4) answers passes through
  test/cli-capture.ts, which runs the checker on every capture:
  `calls` (CALLS9), `events` (EV7 in process, EV9), `history` (HI1 in
  process, HI3), `cancel` (CANCEL8) and `timers cancel` (TIMERS8), with
  `error`, `unsupported` and `instead` on stderr, alongside ACT11 and IN9.
  All five suites passed alone (63 ok). Still to do: criterion 6 for
  `deploy golem`, `deployments golem` and `rollback golem`
  (tickets 76 and 77, after tickets 32 and 13).
- 2026-12-19: criterion 6 for `deploy golem` (its `DeployedGolem`,
  already checked against the schema by core GD3 and on a server by
  scripts/cli-deploy.mjs) and for `deployments golem` (`DeploymentGolem`,
  ticket 77: core GD11, and on a server CLI-DG3 of
  scripts/cli-deploy-generated.mjs, waiting for a Golem slot). Left:
  `rollback golem`, which waits on ticket 102.

- 2026-12-20: criterion 6 complete. `rollback golem`'s `--json` and
  `--dry-run` documents were validated against `rollback golem`'s schema
  (`RolledBackGolem`) on a server by CLI-DG5, in main-18's slot (Golem 1.6.5,
  a worktree at 3cd55ed3, parts setup, old, deploy, guard and deploys: 131 ok,
  2 not ok, no G34; kept at
  `/private/tmp/shem-golem-failed/2026-12-20T13-01-33-884Z-53317`); `deploy
  golem` (CLI-D1, CLI-DG1) and `deployments golem` (CLI-DG3) passed again
  there. The two not ok are old-agents' (ticket 102's, known causes):
  `old-agent-served-on-old-code` waits for ticket 32 (decision 516), and
  `old-agents-moved-by-the-deploy` was the check's expectation, not the deploy
  (G43 on Golem 1.6.5; its fix is on branch `t102-old`). Neither touches this
  ticket's criteria. Every criterion is met (1 to 4 and 7 to 9 on 2026-12-17,
  3's Golem part by `output-url`, 5 on 2026-12-18, 6 now). Closed.
