---
id: 165
title: "cloudflare-local's runtime warnings reach Shem's stderr, so CLI-CF1 fails"
state: closed
kind: bug
area: [provider-cloudflare, cli]
assignee: agent-a823b6689371f217e
created: 2026-12-26
updated: 2026-12-26
decisions: [811]
resolution: fixed
closed_by: agent-a823b6689371f217e
---

## Problem

`test/cli-local.mjs` CLI-CF1 runs each command on memory and on
cloudflare-local and requires the same stdout, exit code and stderr
(memory's own note aside). On cloudflare-local, workerd sometimes
writes its own warning while a command runs:

```text
(one line, wrapped here)
workerd/io/actor-sqlite.c++:1045: warning: NOSENTRY SQLite alarm
handler canceled with requestScheduledAlarm.; scheduledTime = ...;
actorId = ...
```

Since ticket 57's entry of 2026-12-17, `src/local.mjs` writes each
runtime stderr line as Shem's own note line (`shem: workerd: <line>`;
with `--json`, `{"shem":"workerd: <line>","kind":"note"}`), checked by
CLI-CF8. The line then appears on the command's stderr, where memory
prints nothing, and CLI-CF1 fails:

```text
call fn/countdown from:=2: stderr, but memory's note
+ [ 'shem: workerd: workerd/io/actor-sqlite.c++:1045: warning:
  NOSENTRY SQLite alarm handler canceled with
  requestScheduledAlarm.; ...' ]
- []
```

The warning depends on timing: an alarm cancelled while its handler
runs. CLI-CF1 passes or fails from run to run on the same code.

## Seen

- `/Users/john/.tmp/t126-logs/s3-message-shem-cloudflare-test.log`:
  ticket 118 stage 3's landing verdict, 2026-12-26 02:51 to 02:55 EST.
  The Cloudflare code under test was main's at 0f247d05 (stage 3
  changes no core or Cloudflare file).
- `/Users/john/.tmp/t126-logs/m-cf-properties-1.log`: a Cloudflare
  properties run on main, 2026-12-25.
- `/Users/john/.tmp/t32-a4/props-shem-cloudflare.log`: a Cloudflare
  properties run (two occurrences).
- Ticket 57's log, 2026-12-17: CLI-CF1 met the same line in a full
  `npm test` on main.

## Fix (the coordinator's ruling, 2026-12-26)

Fix it at the Cloudflare provider's boundary. The local runtime's own
warning lines (workerd's NOSENTRY and the like) must not reach Shem's
error output as if they were Shem's, so that memory and cloudflare-local
print the same thing. Do not relax CLI-CF1. CLI-CF8 and its mutant
describe the note-line behaviour this replaces, so they change with
it, in a new decision that names the ticket 57 entry it amends.

## Criteria

- CLI-CF1 compares stderr exactly as now and passes with workerd's
  warning present, shown by a check that injects the warning line (as
  CLI-CF8 does) into a cloudflare-local command's runtime stderr.
- A mutant that lets the runtime's line through to the command's stderr
  is caught.
- Shem's own lines and a runtime failure that ends the command (not a
  warning) still reach stderr.
- The guide, the Cloudflare page and the README say where the runtime's
  warnings go.

## Resolution (2026-12-26, decision 811)

- `src/local.mjs`: `runtimeDiagnostic` recognises workerd's own
  diagnostic lines, and `asNotes` gives them to the launcher's log,
  `runtimeLog(home)`, `.shem/cloudflare-runtime.log`, instead of the
  command's stderr. Other runtime lines stay note lines.
- `test/cli-local.mjs` CLI-CF8 injects the warning, split across
  chunks, beside an application's line. The warning is logged, the
  command's stderr is memory's (empty) when the runtime wrote only the
  warning, and the other lines are notes with and without `--json`. Its
  mutant lets the diagnostic through to stderr and is caught. Without
  the fix CLI-CF8 fails (run against main's `src/local.mjs`).
- Ticket 114's record of CLI-CF8's mutant failing `/matches no shape/`
  describes the check before this decision.
