---
id: 558
title: "Golem: every golem-local command deploys the app again, about 21 s each"
state: closed
kind: bug
area: [provider-golem]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-02
decisions: [1401]
resolution: fixed
closed_by: agent-a823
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

## Fix

- `local.mjs`'s `start` hashes the generated application
  (`revisionOf`: the files it is built from, as `generate` writes them,
  and this package's sources its tsconfig includes, each named) into
  the label `shem-local-<16 hex digits>`, written as `version:` in the
  generated `golem.yaml`, so the deployment carries it.
- Before deploying to a `--golem-server`, it reads the label of that
  server's current deployment from Golem (`deployedLocal`, over
  deploy.mjs's new `currentVersion`: `GET /v1/envs/{env}`'s
  `currentDeployment.deploymentVersion`), never a local file. The
  same label: no deploy, and the note `golem-local: <api> already runs
  <component> at this revision (<label>), so it is not deployed again`.
  Another label, none of the app there, a label that cannot be read,
  or a throwaway server: deployed, the note ending with which.
- Checks: `scripts/cli-local.mjs`'s CLI-GL6, offline, with a stand-in
  Golem that reports the label of the manifest last deployed: none
  there deploys; the same build deploys nothing; a changed bundle
  deploys, naming the label the server ran; an unreadable label and a
  throwaway server deploy. `scripts/local-deploy-mutants.mjs` (test.sh's
  setup part) applies always-deploy (caught: "an unchanged build the
  server already runs was deployed again", exactly CLI-GL6) and
  never-deploy (caught: "a build the server does not run (none of it
  deployed there) was not deployed", exactly CLI-GL5 and GL6).
  always-deploy is main's behaviour, so it is the fail-first.
- Live: `scripts/cli-local-golem.mjs`'s CLI-GLS5, after GLS1 to GLS3
  on the run's server: a later command against the unchanged app
  leaves what Golem reports unchanged (the current deployment's
  revision and label, the label the build's revision, and the count of
  deployments), not judged by time, which load moves; the app's
  greeting changed and built, the next command deploys it, naming the
  label the server ran, moves the current deployment to its label with
  one deployment more, and answers `"Hi, Ada!"`.

## Log

- 2027-01-01: filed from ticket 545 (the coordinator). Cause read in
  `local.mjs`'s `start`: `gen` then `deploy` on every command.
- 2027-01-01: fixed (decision 1401): the build's hash is its
  deployment's version label, read back from Golem before a deploy.
  Offline rows pass: CLI-GL6, and both mutants caught with their exact
  sets. Open for its live row, CLI-GLS5, queued under the suite lock.
- 2027-01-02: closed by agent a823. The live row ran under the suite
  lock at load 23, at 159368504: the control passed CLI-GLS5 (the
  unchanged command took 2.0 s and left the deployment as it was,
  `shem-local-7e2e17b6350ba26a`, current 0, count 1; the changed app's
  deploy took 32.5 s and moved it to `shem-local-39af37e146246a2e`,
  current 1). `always-deploy` failed CLI-GLS5 ("an unchanged app the
  server already runs was deployed again"), and `never-deploy` failed
  CLI-GLS1 to GLS3 and GLS5 ("no component is deployed in that
  environment"). Logs in `/Users/john/.tmp/agent-a823-logs/t558/live/`.
