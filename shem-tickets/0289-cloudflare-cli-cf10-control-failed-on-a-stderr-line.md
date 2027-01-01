---
id: 289
title: "Cloudflare: CLI-CF10's control failed once on a stderr line no output shape describes, on memory"
state: closed
kind: bug
area: [core, provider-cloudflare, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-28
updated: 2026-12-31
decisions: [391, 1062]
resolution: fixed
closed_by: null
---

## Problem

At ticket 173's fourth landing (2026-12-28, 05:02), in Cloudflare's
`npm test`, `check-seed-mutants.mjs`'s control failed. CLI-CF10
(`test/cli-local.mjs`) failed unmutated on `shem try stopper null calls
--count 1 --timeout 500ms --json --provider memory`: "its output does
not match shem output-schema: | try: a stderr line matches no shape of
its entry". The batch was a harness error, and the landing held.

What is known:

- The line itself was not recorded (ticket 288: the cause was cut; the
  logs went with the TMPDIR, ticket 290). Kept:
  `~/.shem-test-failures/test-2026-12-28T09-57-53-031Z-8lnvF3/`.
- By `test/properties/output-check.ts`, the line was not JSON with
  `shem` and `kind` (a Message), and did not start with "shem: "; so it was
  a raw stderr write, or JSON with neither `shem` nor `error`.
- In the same `npm test`, `cli-local.mjs`'s own CLI-CF10 passed; it
  passes run alone, and the command run by hand writes only the
  expected note. The control passed at every earlier kept run
  (2026-12-20, 2026-12-25).
- Ticket 173's change only rewords what reaches the existing `defect`
  sink; it adds no write to stderr. Unverified: whether the line is a
  race of the `calls` method's stopping turn under load.

## Expected

`shem try` on memory writes on stderr only lines its output shapes
describe, every time.

## Plan

- With ticket 288, the next failure prints the line. Find what writes
  it, and fix it there.
- Meanwhile (the coordinator's ruling): close the one class of stderr
  line nothing handled, Node's own warnings, which with `--json` had no
  shape.

## Done when

- With `--json`, a warning of Node's own is a `Message` of kind
  `warning`; a check forces one and finds every stderr line shaped,
  with mutants that drop the listener or keep Node's own printing.

## Log

- 2026-12-28: the narrowing, from the code (the failing line was not
  recorded). With `--json`, try's stderr shape is an `Error` or a
  `Message`. On `shem try --provider memory --json`:
  - every log goes through `stderrLogger` (`cli/root.ts`), a `Message`
    whatever its text. Effect's default logger, for a fiber outside
    that context, writes to stdout (`console.log`), which would fail
    otherwise;
  - try's own lines are `Message`s or `Error`s, but for a 401 or 403
    body written as it is, which memory never answers;
  - the other raw stderr writers in core (`versions.ts`, `events.ts`,
    `history.ts`, `dev.ts`, an `Http.ts` fallback) are not on this
    path, and a successful run exits naturally, its writes drained;
  - Node's own warnings (`(node:<pid>) <name>: ...`) were the one class
    nothing handled: no `warning` listener was installed. Which warning
    it was is not known: core's and Effect's timers clamp their delays
    (no `TimeoutNegativeWarning`), and no listener is added per call.
- 2026-12-28: fixed (decision 1062): with `--json`, `main` removes
  Node's own printing of warnings and writes each as a `Message` of
  kind `warning`, with its `name` and `code`. Checks
  `test/cli-warnings.ts` (WARN1, WARN2) and its mutants
  `warnings-unhandled` and `node-printing-kept`, which fail WARN1 in
  the words CLI-CF10's control failed in ("a stderr line matches no
  shape of its entry"). This closes the only unhandled class. If
  CLI-CF10's control prints a whole line (ticket 288) that is not a
  Node warning, this ticket reopens.
- 2026-12-31: landed on main, its decision renumbered 1062. Before
  landing, CLI-CF10's memory command (`calls`, `throws` and
  `misencodes` in turn) ran 550 times on main 47676f943, 12 and then 40
  at once, beside a Cloudflare `npm test`, with every stderr line
  checked as `cli-local.mjs` checks it: no line failed, so the line was
  not seen again. The three earlier kept failures with this message
  (2026-12-17 and 2026-12-18) were other lines: workerd's NOSENTRY
  warning on cloudflare-local, fixed by CLI-CF8, and `try`'s
  confirmation prompt.
