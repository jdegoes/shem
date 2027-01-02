---
id: 574
title: "Console: an events stream refused with a 5xx leaves the connection reading \"connected\""
state: closed
kind: bug
area: [console, web, tui]
assignee: a2565
created: 2027-01-02
updated: 2027-01-02
decisions: [1281]
resolution: fixed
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
- 2027-01-02: not covered by ticket 559's change: 559 fails any answer
  other than 200 at once with `kindOf`'s kind, so a 5xx still reads
  `bad-answer`, and `tracked` still sets connected for it.
- 2027-01-02: the change (decision 1281, provisional). `downStatus`
  (`src/core/client.ts`) is a 5xx other than 501. Both readers ask a
  stream answered so again after decision 1280's waits, as a lost one,
  whether or not it was answered before; after the last wait it fails
  `unreachable` with "the events stream was lost: it answered 502:
  …", with what it said, which `tracked` reads as lost. A 501, a 405 and a
  4xx fail at once, as before.
- 2027-01-02: the cases.
  - `test/unit/events-down.test.ts`: the terminal's tracked client over
    a `fetch` that answers every `?events` with the status. For 502 and
    503: asked three times (two waits), the connection passes
    connecting, reconnecting, lost, and lost names the status and the
    body's words. For 501: asked once, connected with `events: false`.
    For 404: asked once, connected.
  - `test/system/web/events-down.walk.ts`: behind the capability stub,
    with `GET /?events` answered 502 or 503 and every other route the
    real app's (a route of the walk's own table; the stub's file is
    unchanged), the header's chip reads `◌ reconnecting` within 5 s
    while the list's reads answer.
- 2027-01-02: fail-first on main d54c1b96b's `src`
  (`evidence/ticket-574/`): the unit's 502 and 503 cases, "asked once,
  then after each of the two waits: expected 1 to equal 3"; the walk's
  502 and 503 cases, "the chip read ["● connected"]: expected false to
  be true". The 501 and 404 cases pass there too, as they should: they
  read as today.
- 2027-01-02: the Shem guide and the website's CLI guide say a 5xx other
  than 501 is asked again, and a 501 is not.
- 2027-01-02: the properties run failed in integration at
  `overview.test.ts` C31 (Restart on shem dev): "Cannot access Atom:
  registry is disposed", thrown by `streamHooks`' `opened`. A 503 during
  the restart is now asked again, and the test's client layer, with its
  registry, closes before the view reading the stream does, so the retry
  outlived the registry. The fix ends it at its source. `scopedEvents`
  ends every events stream of the client when the client's layer
  closes, waits for them to end, and then lets the registry be
  disposed; both hosts' clients (`httpTracked`, `src/web/browser.ts`)
  use it. A write to a disposed registry still throws.
- 2027-01-02: the case, in `test/unit/events-down.test.ts`. Every
  `?events` answers 503, and the reader is forked outside the client's
  layer. Once the connection reads reconnecting, the layer's scope is
  closed and the registry disposed. The reader ends successfully, and
  500 ms later the stub has still been asked only once. Fail-first on
  the branch's `client.ts` without `scopedEvents`
  (`evidence/ticket-574/fail-first-disposed.txt`): "the reader ended:
  Failure(Cause([Die(Error: Cannot access Atom {}: registry is
  disposed)])): expected false to be true".
- 2027-01-02: the terminal's client is `httpTracked`
  (`src/tui/client.ts`), so under Bun its streams end the same way. The
  unit case goes through that same layer.
- 2027-01-02: the close waits 5 s at most (`scopedEvents`' `endMs`). A
  stream that has not ended by then is a defect, "an events stream did
  not end within … ms of the client closing: (its address)", and the
  close does not wait for it. The case: a stub client whose stream
  ignores the interrupt (3 s, uninterruptible) and a 100 ms bound. The
  close returns within 1 s, failing with the message and the stream's
  address. Fail-first on the unbounded `scopedEvents`
  (`evidence/ticket-574/fail-first-deaf-stream.txt`): "the close
  returned in 2981 ms: expected 2981 to be below 1000".
- 2027-01-02: the runs, on the branch rebased onto aaea0ceab: the core build
  and the console's reinstall; `node test/run.mjs --changed origin/main`
  passed; the whole unit tier (`--tiers unit`, decision 1208's interim
  step) passed; `--properties --changed origin/main` passed, every tier
  (web on Firefox and WebKit, integration with `overview.test.ts` C31,
  Golem actor detail, web on Cluster); the website's `npm test` passed.
  Main moved on after that only in ticket 585's runner selection
  (`test/changed.mjs`), which none of this ticket's files import, so by
  decision 1206 nothing was run again.
