---
id: 375
title: "Console TUI: Settings and permissions (C35, C3, C34, C44)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Settings holds, in the same order on both hosts: Connections (writes off by
default, switched on per connection and per kind: invoke, cancel, retry,
rewind, fork, edit, repair, hold, bulk, deploy; `--read-only` forces them all
off, C35), Agent (model, guardrails, consent), Redaction,
Checks, Check export, Keys (remap and single-key shortcuts off, per user in
`~/.config/shem/console.json`) and Display. In the terminal the theme follows
the terminal's palette, so Display has no theme choice, and a remap refuses a
key the terminal cannot see. The model is the core Logic of ticket 233.

## Expected

- Settings per G-UI §10 as a terminal view of #233's Logic, the project file's
  shared settings marked, writes off disabling every write key with "Writes are
  off for this connection" in the command line.
- Permissions per connection and per kind, and `shem console --read-only`,
  which no setting can turn back on in that session.
- The permission is enforced where the write is made, in the core's command
  layer in the terminal's own process (#336), not by the keys: a write reached
  through the palette, an agent proposal or a direct call on the core's
  commands is refused when its kind is off.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #233 (the
  Settings Logic) and #343 (Connect). The agent's guardrails come with #231
  (step 4) and check export's settings with #227 (step 6).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes).
- Web counterpart: #233. The Logic is #233's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #252 (roles on verifiers): until it lands roles are not
  shown.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 31, 69.
- Part of #187 (the umbrella).
- Map items: C35, C3, C34, C44 (`research/console-functionality.md`).
- Guide sections: "Settings (§10)"; "10 Settings"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `92-settings.txt`,
  `102-writes-off.txt`, `159-settings-agent.txt`,
  `221-settings-check-export.txt`, `35-connect-list.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/settings.play.ts` (`OpenTuiPlay`, FFI-free): the
  sections' order matches the web's; the project file's shared settings are
  marked; a remap to a bound key is refused naming its action; a remap never
  makes a key write alone; a remap to a key the terminal cannot see is refused;
  Display has no theme on the terminal; each write kind's switch disables only
  its keys; under `--read-only` every switch shows off and locked.
- **Integration:** `test/integration/tui/settings.test.ts`, the TUI view over
  the real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: turning writes on for the throwaway app's connection enables the
  write keys; a remap is written to a temporary config file and read back by a
  new TUI session. Security, in `test/integration/tui/permissions.test.ts`:
  with retry off (and again under `--read-only`), a retry reached by its key,
  by the palette, by an agent proposal's Review (stub model endpoint) and by a
  direct call on the core's retry command is refused, and the app shows no new
  turn (`shem inspect`); with only invoke on, a cancel is still refused. The
  check export's Test (one redacted sample to a webhook the test starts) lands
  with #227 as a `describe` block in `settings.test.ts`; roles land with #252.
- **System:** `test/system/tui/settings.frames.ts` on Bun (#333): the settings,
  agent, check export and writes-off frames at 80×24 and 140 columns against
  `92-settings.txt`, `159-settings-agent.txt`, `221-settings-check-export.txt`
  and `102-writes-off.txt`, and a session started with `--read-only`; a parity
  scenario for the section list (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
