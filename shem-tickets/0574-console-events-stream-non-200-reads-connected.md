---
id: 574
title: "Console: an events stream refused with a 5xx leaves the connection reading \"connected\""
state: open
kind: bug
area: [console, web, tui]
assignee: a2565
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Found by reading, while working on ticket 560. No run shows it yet.

- The web feed (`src/web/feeds.ts`, `open`) ends a feed whose upstream
  `?events` answers anything but 200 with `kind: kindOf(status)`.
- `kindOf` (`src/core/client.ts`) reads 400, 401, 403, 409 and 422 as
  refused, 404 as not-found, and 405 and 501 as unsupported. Every
  other status, a 500, 502, 503 or 504 included, is `bad-answer`.
- `tracked` (`src/core/client.ts`) marks the connection lost only for
  kind `unreachable`. Every other kind sets it connected.

So an events stream cut by a proxy's 502, or a server's 503, leaves the
header's chip reading "● connected" while no event arrives.

## Expected

A stream that can't be opened or stays down, for any reason but a
deliberate "not served" (501, 405), counts as the stream being down.
Under ticket 559's states, the header reads "reconnecting" while it
retries, then "lost" with the server's words. A 5xx on any other
request keeps its own handling.

## Done when

- Fail-first, on main: a stub answers `?events` with a 502 and with a
  503, and a web walk and a core unit case assert the chip isn't
  "connected". Each fails on main.
- After the fix, a 501 still reads "not served", and a 404 for an
  unknown actor still reads as today (cases of their own).
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from a849e's findings on ticket
  560, where a 502 couldn't make the chip say "lost". It changes the
  states ticket 559 redefines, so it goes to 559's agent, right after
  559. If 559's change covers it, it closes with 559's commit named.
