---
id: 289
title: "Cloudflare: CLI-CF10's control failed once on a stderr line no output shape describes, on memory"
state: open
kind: bug
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-31
decisions: [391]
resolution: null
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

## Done when

- The writer of the line is found and fixed, with a check that fails
  without the fix.

## Log

- 2026-12-31: not reproduced. CLI-CF10's memory command (`calls`,
  `throws` and `misencodes` in turn) ran 550 times on main 47676f943,
  12 and then 40 at once, beside a Cloudflare `npm test`, with every
  stderr line checked against shem output-schema as `cli-local.mjs`
  checks it: no line failed. The three earlier kept failures with this
  message (2026-12-17 and 2026-12-18) are other lines: workerd's
  NOSENTRY warning on cloudflare-local, fixed by CLI-CF8, and `try`'s
  confirmation prompt, not this command's. Since ticket 288 the message
  carries the line, so the next failure names it; the ticket stays open
  until then.
