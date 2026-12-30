---
id: 379
title: "Console TUI: packaging on Bun and release"
state: open
kind: chore
area: [console-tui, console]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`@effect/ui-opentui` renders on OpenTUI, whose FFI needs Bun 1.3.14+ or Node
26.4+ with `--experimental-ffi` (`research/console-ui-effect-ui.md`). This
machine has Node 26.0.0 and Bun 1.3.14, so the terminal host runs on Bun
(decision 915). OpenTUI ships native Zig binaries per platform
(`research/console-ui-architecture.md`, "Risks"), which constrains where a
distributed `shem console` runs. Shem itself runs on Node; nothing yet says how
`shem console` finds Bun, what it says when Bun is missing, or which platforms
are supported. The package's Effect version and the web bundle are #273's.

## Expected

- `shem console` (the terminal) starts the TUI host on Bun 1.3.14 or later:
  it finds `bun` on the path or through `SHEM_BUN`, and when Bun is missing or
  too old it says so in one line, with how to install it, and exits non-zero;
  `shem console --web` needs no Bun.
- Supported platforms named and tested: macOS and Linux, arm64 and x64, with
  OpenTUI's native binary for each pulled in by the package's dependencies;
  others refused with a message, not a crash. Each is tested by a CI job of
  #335's workflow, one per platform: macOS arm64 (`macos-15`), macOS x64
  (`macos-15-intel`), Linux x64 (`ubuntu-24.04`) and Linux arm64
  (`ubuntu-24.04-arm`).
- Node 26.4+ with `--experimental-ffi` left as a later option, documented, not
  required.
- `code/README.md` and `scripts/push-shem.sh` cover the package and its Bun
  requirement; `code/shem-console` stays buildable inside `code/` on its own.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #273
  (packaging, the Effect version and release) and #335 (CI, which installs Bun
  and must carry the four-platform matrix this ticket's system test runs on).
- The map's "Order to build" (`research/console-functionality.md`): step 1's
  host, released once the read-only screens of step 2 ship.
- Web counterpart: #273, and #238 (browser support, locale, time zones,
  telemetry and error reporting) for the terminal's locale and error logs,
  which follow the same decisions.
- Part of #187 (the umbrella).
- Guide sections: "The frame" ("TUI") (`research/console-interaction-guide.md`).

## Done when

- **Unit:** `test/unit/tui/find-bun.test.ts`: the Bun lookup (path, `SHEM_BUN`,
  too old, missing) and the platform check (each supported pair accepted, an
  unsupported one refused), each message from the core's copy catalogue.
- **Integration:** `test/integration/tui/launch.test.ts`: `shem console`,
  started from Node as a user would, launches the TUI host on Bun against
  #331's throwaway `shem dev` SQLite app (under the pty, decision 916); with
  Bun hidden from the path it prints its one line and exits non-zero; `shem
  console --web` starts with Bun hidden.
- **System:** `test/system/tui/install.frames.ts` on Bun (#333): a clean
  install of the packed package (`npm pack`) into a temporary folder runs `shem
  console` against a throwaway app and draws Overview's first frame at 80×24.
- **CI:** #335's workflow runs this ticket's three files on each of the four
  platform jobs (`macos-15`, `macos-15-intel`, `ubuntu-24.04`, `ubuntu-24.04-arm`),
  and the ticket closes when all four pass.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  Bun requirement and the platforms, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
