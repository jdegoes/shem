---
id: 406
title: "Shem: serve the provider's name and the code version to the console"
state: open
kind: feature
area: [http, console]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 964]
resolution: null
closed_by: null
---

## Problem

Found while building ticket 339 (the terminal's frame). The guide's
header (`research/console-interaction-guide.md`, "The frame", TUI) names
the connection, its provider and its code version
(`shop prod · SQLite · v14`). Shem's HTTP surface (`src/shem/Http.ts`)
serves actors, calls, events and cancels. It serves nothing that says
which provider runs the application (`provider.platform` is internal)
or which code revision is deployed. The console's header therefore
shows the connection's name and URL only, on both hosts.

## Expected

- A read-only route (for example `GET /?meta`, behind the same gate as
  inspection) answers the provider's name and the code version or
  revision the application runs, where the provider knows it (S17,
  ticket 258).
- The console's client reads it once per connection. Both hosts' headers
  show it, and the terminal's header test (ticket 339's
  `test/integration/tui/frame.test.ts`) asserts it in place of its
  absence.

## Plan

- Shem: the route, on every provider (the platform name is already
  known to each), the version from ticket 258 where it lands.
- Console core: a Query for it beside `ActorCounts` in `src/core/frame.ts`.

## Done when

- Shem's tests cover the route on each provider, and `HTTP.md` and the
  website document it.
- The console's header shows the provider and version on both hosts,
  with unit, integration and system tests.
