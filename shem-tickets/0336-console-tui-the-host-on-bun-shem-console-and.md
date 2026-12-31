---
id: 336
title: "Console TUI: the host on Bun, shem console and its Shem client"
state: closed
kind: feature
area: [console, console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [728, 736, 784, 915, 916, 960, 961]
resolution: fixed
closed_by: null
---

## Problem

The web console reaches Shem through a local server, `shem console --web`
(#191), so the browser never holds the token or the model's key. The terminal
has no browser: by decision 915 it is `@effect/ui-opentui` on Bun, and the
architecture note's "What must differ" says the TUI "can embed a Node or Bun
client or talk to the same API" (`research/console-ui-architecture.md`).
OpenTUI's FFI needs Bun 1.3.14+ or Node 26.4+ with `--experimental-ffi`
(`research/console-ui-effect-ui.md`); this machine has Node 26.0.0 and Bun
1.3.14. Nothing yet starts the terminal host, holds its connection or routes its
first screen.

## Expected

- `shem console` starts the terminal host on Bun; without Bun (or a Node with
  FFI) it exits non-zero with one line naming what to install, and suggests
  `shem console --web`.
- The core's `ShemClient` service runs in the TUI's own process through a
  terminal Layer that holds the connection's bearer token and the model's key;
  only the Layer differs from the web's, not the interface (#190).
- `RouterStack` gives the drill-down stack with Back; the first screen comes
  from argv, and a deep link (C7) is the same route the web uses: `shem console
  /order/o-48213/history?turn=42` opens that turn on the reader's own connection
  of the link's name, after Connect when they have none (guide 4.2, use case
  50).
- `shem console` opens the last connection; `shem console --url ...
  --token-env SHEM_TOKEN` connects without saving the token in argv (guide 1).
- `q` quits through `OpenTuiCommand`, restoring the terminal (alternate screen,
  cursor, raw mode) also on a crash or `SIGINT`; a running job keeps running in
  the job service (#266), and quitting with one being watched says so.
- The terminal's runtime options: `--no-color`, a connection by name, and the
  read-only flag, from the same parser as the other `shem console` commands
  (#267).

## Plan

- After #189 (whose TUI slice this hardens into the host); needs #190 (the core
  and its `ShemClient` interface) and #331 (the fixture, its gated variant
  included). #276 (session state) comes after it and keeps the terminal's
  session on disk, not in a tab.
- It does not wait on #333: its system test spawns the TUI with a minimal pty
  helper of its own (`Bun.spawn` with its `terminal` option, decision 916), in
  `test/system/tui/host.frames.ts`; #333's helper replaces it when it lands.
- A job being watched at quit comes with #266 (the job service, step 6): until
  then `q` quits with nothing to say about jobs.
- Step 1 of the map's "Order to build" (`research/console-functionality.md`),
  finished alongside #190 at the start of step 2: every other terminal ticket
  comes after it.
- Web counterpart: #191 (the backend the browser talks to); its threat model
  (#192) covers the token here too: the token stays in the process and is never
  printed, logged or put in a copied command.
- Map items: C1, C7 (`research/console-functionality.md`).
- Guide sections: "The frame" ("TUI"); "1 Connect (C1, C2, C3)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `32-first-run.txt`,
  `33-connect.txt`, `35-connect-list.txt`, `269-history-copy-link.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/host.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  argv parsing (a route, `--url` with `--token-env`, a connection by name,
  `--no-color`, the read-only flag) gives the route opened and the stack built;
  a deep link from argv is the same route the web's link names (#190's route
  union); `q` dispatches the quit Command.
- **Integration:** `test/integration/tui/host.test.ts`, the terminal Layer over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - with no saved connection the first-run route opens; with one it opens the
    last connection; a connection by name reaches the fixture and reads the
    actor list;
  - on #331's gated variant (a bearer token required, decision 916):
    `--token-env SHEM_TOKEN` connects, a wrong token gets 401, and the token's
    value is in no frame, log line or copied command;
  - the read-only flag turns every write off; a dropped connection shows the
    stale state and resumes.
- **System:** `test/system/tui/host.frames.ts`, the real `shem console` on Bun
  under a pty (`Bun.spawn` with `terminal`, 80×24 and 140 columns), against the
  fixture:
  - a deep link from argv opens at its view; `q` quits;
  - the terminal is restored after `q`, after `SIGINT` and after a crash the
    test causes: the output ends by leaving the alternate screen and showing the
    cursor, and `stty -a` on the pty shows raw mode off;
  - the token is not in the argv of `shem console` or of any child it starts
    (read from `ps`), not in a child's environment, and every file the host
    stores is mode 600;
  - a run with Bun absent from the path prints the one-line message naming what
    to install and `shem console --web`, and exits non-zero;
  - its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's `shem console` (the terminal host, its runtime and its flags), per
  AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: built (decisions 960 and 961). `shem console` takes
  `--token-env`, `--name`, `--connection`, `--read-only`,
  `--production`, `--no-color` and a link, and hands the terminal its
  headers on descriptor 3. `src/tui/main.ts` reads them and the saved
  connections (`src/tui/store.ts`), `src/tui/start.ts` decides what opens
  (the first run when nothing does), and `src/tui/host.ts` runs it,
  restoring the terminal on a crash too. The drill-down stack stays the
  core's rather than `RouterStack` (decision 961). A job being watched at
  quit comes with #266: `q` quits with nothing to say about jobs.
- Tests: unit `test/unit/tui/host.play.ts` and `saved.test.ts`;
  integration `test/integration/tui/host.test.ts`; system
  `test/system/tui/host.frames.ts` (with `crash-host.ts`, the planted
  crash) at 80×24 and 140 columns; a parity scenario, "the terminal host's
  start (#336)", in `test/system/parity.test.ts`. Raw mode is read from
  the pty's termios local flags (ICANON, ECHO), which is what `stty -a`
  prints. Closed.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket in it;
  the website's `npm test` passed on main at 683993d8d (42 pages and llms.txt, 0
  broken links), so this ticket's docs build and link.
