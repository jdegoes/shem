---
id: 558
title: "Golem: every golem-local command deploys the app again, about 21 s each"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Each `shem` command run with `--provider golem-local` deploys the
application to the Golem server again before it runs, even when
nothing changed since the last deploy to that server. In
`code/shem-golem/local.mjs`, `start` generates the application and
calls `deploy` on every command, with no check of what the server
already runs, and notes `golem-local deployed <component> to <api> in N s`.

Measured in ticket 545's fail-first run (2027-01-01, under the suite
lock, one throwaway server; log `t126-logs/t545/ff/ff.out`):

- each golem-local command with `--golem-server` took 21 to 26 s
  (call 26.2 s, create 22.8 s, call 22.4 s, submit 25.3 s, attach
  21.2 s). The first says `golem-local deployed agents-local:main to
  http://127.0.0.1:60609 in 21.9 s`, so the deploy is nearly all of it;
- the same commands with `--url` against `shem serve --provider
  golem-local` took 0.3 to 0.9 s each, the deploy made once when
  `serve` started (its ports file after 20 s);
- under load (ticket 545's first report, from ticket 504's live row),
  the same commands took 30 to 45 s each.

So cli-local-golem's CLI-GLS1 and CLI-GLS2 spend about two minutes on
deploys of an unchanged app, and a user's every command waits 20 s or
more.

## Expected

A golem-local command deploys only when the app changed: it reads the
revision deployed on that server (a hash of the generated
application, kept where the server shows it) and skips the deploy
when it matches. A command after the first, against the same
unchanged app, starts in about a second, as a `--url` command does.

## Plan

- Record a content hash of the generated application with its deploy
  (for example in the component's environment or a file the launcher
  keeps per server), and compare it before deploying.
- Deploy when it differs or cannot be read; say which in the note.
- Check it in cli-local-golem: a second command against an unchanged
  app makes no deploy (no deploy note, and well under the first's
  time), and a changed app is deployed again. Add the mutant that
  always deploys, and one that never does.

## Done when

- A golem-local command against an unchanged, already deployed app
  does not deploy it, and a changed app is deployed, checked live with
  both mutants.

## Log

- 2027-01-01: filed from ticket 545 (the coordinator). Cause read in
  `local.mjs`'s `start`: `gen` then `deploy` on every command.
