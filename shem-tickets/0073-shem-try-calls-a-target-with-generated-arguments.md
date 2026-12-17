---
id: 73
title: "shem try calls a target with generated arguments"
state: closed
kind: feature
area: [core, tests, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: fixed
closed_by: 732017de
---

## Problem

After a change an agent wants a quick check that a target still answers
sensibly; hand-written calls cover one argument. Shem's property suites
generate every shape of their input, with coverage checks.

## Expected

`shem try <target> [--count n] [--seed s] [--provider p]` calls the target
with arguments generated from its Schema, covering shapes (empty, boundary,
each union member), and reports each outcome class: results, typed errors,
interruptions, defects, refusals and timeouts. A defect on an argument that
decodes is the finding (so are a 400 to a generated argument and a call past
`--timeout`), exit 1 if any. An actor's target is `<actor> <method>` (a fresh
actor per case) or `<actor> <key> <method>` (one actor).

## Plan

- Arbitraries from Effect Schema, shape-enumerating rather than random-uniform
  where the Schema allows.
- Actors: a fresh actor per case (`<actor> <method>`), or one actor named by
  its key (`<actor> <key> <method>`), as `call` names it.

## Done when

- test/cli.ts tries a function that defects on one shape and sees it reported
  with its seed; documented.

## Spec

`shem try` calls one target many times with arguments generated from its
Schemas and reports what came back, by shape of argument and kind of
outcome. A defect on an argument that decodes is the finding.

- **Forms.**
  - `shem try fn/<name>`: generated arguments.
  - `shem try <actor> <method>`: each case on a fresh actor, its
    constructor argument generated too (through `POST /<actor>`).
  - `shem try <actor> <key> <method>`: every case on the one actor the key
    names (the key as `call` reads it), in order, so its state carries
    from case to case.
- **Options.** `--count <n>` (default 100) cases in all; `--seed <s>` (a
  fresh one when absent, always reported); `--timeout <duration>` per call
  (default 10s); `--max-elements <n>` read from a stream before stopping
  it (default 100); `--json`; `--yes`; the inherited `--app`, `--url`,
  `-H`, and `--provider` (ticket 57), `--target` (ticket 78).
- **Generation.** From the target's argument Schema (and, for a fresh
  actor, its constructor's): first every shape class once (each union
  member, each literal, empty and one-element arrays and records, an
  optional field absent and present, the bounds a filter declares), to a
  bounded depth and breadth, then random values from the seed until
  `--count`. If `--count` is smaller than the number of shape classes,
  `shem` says which were not reached (stderr). Same seed, same arguments
  in the same order. A Schema with nothing to generate from (a
  `Schema.declare` without one) refuses the target, naming the part.
- **Outcome classes.** For each case: a result; a typed error (grouped by
  error value's tag or JSON); an interruption; a defect; refused (the
  server answered 400 to a generated argument: the Schema's encoding and
  decoding disagree, or the generator is wrong); timed out (`--timeout`
  passed; `shem` stopped the call). A stream counts as its end, or as
  stopped at `--max-elements`.
- **Findings.** Defects, refusals and timeouts. Each finding carries the
  case number, the seed, the shape class, the argument (and key), the
  end, and the exact `shem call` line that repeats it.
- **Output.** stdout is the report. By default, text: a line per shape
  class with its counts by outcome, then each finding with its `shem
  call` line. With `--json`, one object:
  `{"target":"fn/parse","seed":7,"count":100,
  "classes":[{"shape":"union member 2","calls":12,"results":9,
  "errors":{"\"empty\"":3},"interrupted":0,"defects":0,"refused":0,
  "timedOut":0}],"findings":[{"case":41,"shape":"...","argument":...,
  "end":{"defect":"..."},"repeat":"shem call fn/parse ..."}]}`.
  stderr carries only `shem:` lines (notes, shapes not reached, errors of
  `shem` itself). Progress is not printed in a pipe.
- **Exit codes.** 0 no finding (results, errors and interruptions only); 1
  at least one finding; 2 a usage mistake (no target, a target that is
  not there, a Schema with nothing to generate from, a target that
  receives, `--count` not a positive integer, no module, a refused
  confirmation); 3 no application answered (in process or `--url`), or it
  stopped answering part way; 4 not authorized.
- **Confirmation.** `try` makes real calls. In process on memory nothing
  outlives the command, so it asks nothing. On a persistent store, with
  `--url` or with `--target`, it needs `--yes` off a terminal (a prompt on
  one): `try 100 calls of counter add on https://...? [y/N]`. There is no
  `--dry-run`; `--count 0` is refused, and the Schemas it generates from
  are what `shem describe` (ticket 60) shows.
- **Providers.** The calls are `call`'s routes, so `try` behaves on each
  provider as `call` does: in process (memory by default, any `--provider`
  of ticket 57), `--url` (any deployment), `shem serve`. Fresh actors are
  left behind on a persistent store or deployment (said on stderr with
  their count); on Golem and Cloudflare each fresh actor is an agent or
  object made. A defect that only one provider shows is found by running
  `shem check -- try <target> --seed s` (ticket 74).
- **Refuses.** A target that receives (its body is NDJSON, which `shem`
  does not send yet: the CLI's limit); without the module, even with
  `--url` (it needs the Schemas, as `list` does).

Open questions:

- Calls one at a time, or `--parallel n`? One at a time keeps a keyed
  actor's cases ordered and the report repeatable; parallel finds
  concurrency defects. Start with one at a time.
- Should an interruption nobody asked for be a finding? Counted, not a
  finding, for now.
- Shrinking a finding to a smaller argument, as property testing does:
  worth it, but after the first version; the shape class already narrows
  it.
- Generated elements for receiving targets, once the CLI sends NDJSON.

## Use cases

- A developer changes a parser function and runs `shem try fn/parse`
  before committing: 100 calls, every union member covered, no defects,
  exit 0.
- CI runs `shem try` on each function and actor method after the build
  and fails the job on exit 1, printing each finding's `shem call` line
  for the log.
- A coding agent that edited `counter`'s `add` runs `shem try counter add
  --json --seed 1`, reads `findings`, and replays the one defect with the
  `repeat` line while it fixes it.
- An agent hunting a provider difference runs `shem check --providers
  memory,cloudflare-local -- try fn/parse --seed 7` and sees a defect only
  on Cloudflare (ticket 74).
- Against a staging deployment, `shem try counter add --target staging
  --yes --count 20` smoke-tests a release.

## Help sketch

```text
DESCRIPTION
  call a target with arguments generated from its Schema, covering each
  shape; report outcomes by shape, and every defect

USAGE
  shem try [flags] <target>

ARGUMENTS
  target string    fn/<name>; <actor> <method> (a fresh actor per case);
                   or <actor> <key> <method> (one actor)

FLAGS
  --count n             calls in all (default 100)
  --seed s              the generator's seed (default: a fresh one)
  --timeout duration    per call (default 10s)
  --max-elements n      read from a stream, then stop it (default 100)
  --json                the report as JSON
  --yes                 call a store or deployment without asking

INHERITED FLAGS
  --app module                  the application module
  --url base                    call a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

EXAMPLES
  shem try fn/parse --count 50
  # fn/parse, seed 815, 50 calls
  # empty string        3   result 0  error 3  defect 0
  # union member "num"  24  result 24 error 0  defect 0
  # union member "list" 23  result 21 error 0  defect 2
  # finding: case 31, defect "index out of range"
  #   shem call fn/parse '{"list":[]}'
  # (exit 1)
```

## Acceptance criteria

1. `shem try fn/<name>` on a function that answers every argument makes
   `--count` calls, reports each shape class with its counts, and exits 0.
2. Given a function that defects on one union member, `try` reports the
   finding with its case, seed, shape, argument and a `repeat` line, and
   exits 1; running the `repeat` line reproduces the defect.
3. The same `--seed` gives the same arguments in the same order, and the
   report prints the seed when none was given.
4. With `--count` at least the number of shape classes, every class is
   called at least once (a coverage check in the test); with fewer, the
   classes not reached are named on stderr.
5. `try <actor> <method>` creates one actor per case with a generated
   constructor argument; `try <actor> <key> <method>` calls one actor in
   order.
6. A typed error is reported under its value and is not a finding; a
   400 to a generated argument is reported as refused and is a finding; a
   call past `--timeout` is stopped and is a finding.
7. A streaming target is read to its end or to `--max-elements`, then
   stopped, and that is not a finding.
8. `--json` prints one object with `target`, `seed`, `count`, `classes`
   and `findings`, as documented (ticket 79's schema).
9. Refusals exit 2: no target; no such actor, method or function; a
   receiving target; a Schema with nothing to generate from; no module;
   `--count 0`; no `--yes` off a terminal with `--url`, `--target` or a
   persistent store.
10. An application that does not start, or a `--url` that stops
    answering part way, exits 3 with the partial report on stdout; 401 or
    403 exits 4.
11. Fresh actors left on a persistent store or deployment are counted on
    stderr.
12. guides/cli.md and the guide's command-line section document `try`,
    its shape classes, findings and limits; `shem try --help` matches the
    sketch.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected tightened: an actor's target is `<actor>
  [<key>] <method>` instead of `--key`, and refusals and timeouts are findings
  too.
- 2026-12-16: implemented (`cli/try.ts`, its generation in `cli/shapes.ts`;
  `cli/transport.ts` gained `connect`, one application built for many
  requests; tests in `test/cli-try.ts`, TRY1 to TRY12, one per
  criterion; documented in the guide and guides/cli.md).
  - Shape classes: walked on the argument's type side to depth 4, at
    most 16 members of a union and 256 classes. Besides the spec's list,
    a string has "non-empty string" too (so the empty one has its
    complement). A class no generated value has (Effect's arbitrary
    never leaves an optional field present, for one) gets the first
    generated value changed at that place, kept if it is still a value
    of the Schema; a class neither way is named on stderr.
  - A case counts under every class its argument has (a value is in
    several), so a report's calls can add up to more than `--count`; a
    finding's `shape` lists its classes. An argument in no class counts
    under "other shapes"; a Schema with no classes has one, "any value"
    ("no argument" for none).
  - Adjustments: `classes` in `--json` also has `stopped` (a stream
    stopped at `--max-elements`, which the spec counts but its JSON did
    not show); `count` is the calls made (fewer than `--count` when a
    run stops part way). A defect reads as the router sends it ("the
    implementation failed unexpectedly"). A crashing actor's call is
    interrupted, as Shem ends it: counted, not a finding.
  - Open questions, as the ticket leaned: one call at a time (no
    `--parallel`); an interruption is counted, not a finding; no
    shrinking; no elements generated for receiving targets (refused).
  - Choices: the repeat line carries the `--app`, `--url` or `--target`
    `try` was given (never `-H`, which may hold a secret); a fresh
    actor's repeat line names the actor its constructor's argument makes
    (an `arg:` key), not the `create:` one, which memory does not keep.
    A keyed target's key is checked against the constructor first (a
    mistake, exit 2, not a refusal per case). The "not reached" and
    "skipped" notes come after the confirmation, so a refusal is one
    line. A stop part way (exit 3, 4, or 2 for a 404) prints the partial
    report. `--timeout` takes a number and `ms`, `s`, `m` or `h`.
  - Deferred: `--provider` (ticket 57): `try` runs on whatever the module
    or `--url` names, as `call` does; `shem check -- try` (ticket 74).
