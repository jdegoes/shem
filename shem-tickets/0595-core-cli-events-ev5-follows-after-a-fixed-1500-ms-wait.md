---
id: 595
title: "Core's cli-events EV5 kills the server after a fixed 1.5 s wait, not once the stream is open"
state: open
kind: test
area: [shem, cli, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In core's `npm test` (step 47), `test/cli-events.ts` failed EV5. The
run was ticket 581's landing run at 3dce1fadc, about 22:23 on
2027-01-01, with a load average of about 26 to 30:

```text
AssertionError [ERR_ASSERTION]: the server killed mid-stream: stderr
    at expect (.../dist/test/cli-events.js:34:16)
    at main (.../dist/test/cli-events.js:148:9)
```

EV5 starts `shem events --url` against a second `shem serve`, then
SIGKILLs that server. It expects exit 3 and a stderr line matching
`/^shem: .*(lost|went away|stopped)/`. The exit code matched, but
stderr did not, and the assertion's message does not print what
stderr said.

The file's `following` helper waits a fixed 1,500 ms after it spawns
`shem events`, before it returns ("a short wait covers the request's
way to the server"). It does not wait for the route to have answered.
On a loaded machine, a fresh Node process that loads the CLI may not
have opened the stream within 1.5 s. Then the kill comes before the
stream exists, and the command says it could not reach the server
rather than that the connection was lost. Both exit 3.

The same file passed alone at 22:31, 12 of 12, on the same tree, at a
load average of about 32 to 45.

## Unverified

- The mechanism above fits the exit code and the failed match, but
  stderr was not kept, so it is inferred.

## To do

- `following` returns once the stream is known to be open, by a sign
  the command or the server gives, not after a fixed wait.
- `expect`'s failure message says what stderr was when the pattern
  does not match.

## Log

- 2027-01-01: filed by agent-a19f, from 581's landing run: a failure no
  ticket tracked. 581 changes how `longFetch` chooses its transport by
  runtime. Under Node it sends exactly as before, so the CLI's request
  is unchanged.
