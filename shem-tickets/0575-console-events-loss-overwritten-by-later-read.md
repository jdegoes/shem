---
id: 575
title: "Console: an events stream lost before the first reads answer is forgotten by them"
state: closed
kind: bug
area: [console, web, tui]
assignee: a2565
created: 2027-01-02
updated: 2027-01-02
decisions: [1282]
resolution: fixed
closed_by: null
---

## Problem

`tracked` (`src/core/client.ts`) keeps one connection state for every
request. Its `met` sets "lost" on the events stream's `unreachable`
error, and any later request's success (the actor list, inspect, the
counts) sets `{state: "connected", message: null}`. Nothing remembers
that the events stream itself is still down. So a stream that fails
before the first reads answer disappears from the header's chip.

Evidence, from a849e's work on ticket 560 (single-file web walks over
a stub whose `?events` socket is sent non-HTTP bytes):

- Runs 3 and 4 (exit 1): the stub saw `?events` asked once, not as a
  probe, and it sent the bytes at once. After 30 s the chip read
  "● connected" (`page.waitForFunction` timed out: "the chip read: ●
  connected").
- Run 5: the same bytes sent 50 ms later went "lost", with the full
  message, and stayed lost.

Which read overwrote the loss isn't pinned down.

## Expected

The events stream's state is its own. A successful read elsewhere says
the server answers, but it doesn't say the stream is heard. The header
shows the stream down (under ticket 559's states, "reconnecting", then
"lost") until the stream itself is heard again, whatever other requests
answer in between.

## Done when

- Fail-first, on main: a core unit case fails the events stream, then
  answers an actor list, and asserts the stream still reads down. A web
  walk, with the stub failing `?events` at once, asserts the same after
  the first reads answer. Each fails on main.
- After the fix, a stream that is heard again reads connected (a case).
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from a849e's findings on ticket
  560. The runs are in 560's Log. It changes the states ticket 559
  redefines, so it goes to 559's agent, right after 559 and 574. If
  559's change covers it, it closes with 559's commit named.
- 2027-01-02: seen in CI, by the console lead. Run 53240096095
  (jdegoes/shem fde4edd), properties-firefox on ubuntu-24.04 (job
  164878095364): ticket 560's `header-status.walk.ts`, "at 760px, lost
  (garbled)", timed out after 60 s waiting for the lost chip. "The
  chip read: ● connected". The stub's log shows the garbled
  `GET /?events`, then list reads (`/counter`, `/cart`) answered
  after it. The same case passed at 800 px in that run, so it is
  intermittent. Read as this ticket's bug (a read answering after the
  loss sets connected), not yet shown by a run of the fix. It keeps
  560's walk flaky on main until this ticket lands, so 575 goes right
  after 574.
- 2027-01-02: the change (decision 1282, provisional). The connection
  Atom keeps `eventsDown` (`src/core/atoms.ts`), which only the stream
  writes. `tracked`'s stream failure sets it with `lost`, and
  `streamHooks`' `reconnecting` sets it with `reconnecting`. An open, a
  resume, an event, or an answer that the stream is not served clears
  it. While it is set, another read's answer records `at` but keeps the
  state and its reason. This generalises 559's hold on `reconnecting`.
- 2027-01-02: the cases.
  - `test/unit/events-own-state.test.ts`, over a stub client:
    - a lost stream, then a list answering: still lost, with the
      stream's reason;
    - reconnecting, then a list: still reconnecting;
    - lost, then opened or resumed: connected, and a list after keeps
      it connected;
    - lost, then a next try that delivers an event: connected;
    - a 501 stream: connected with events off.
  - `test/system/web/events-lost-first.walk.ts`: behind the capability
    stub, with `GET /?events` garbled (ticket 560's loss) and every other
    route the real app's. The chip reads lost once the first list reads
    have answered. Then `R` reads the list again, and after that read
    has answered and 1 s more, the chip still reads lost.
- 2027-01-02: fail-first on main 1742c87ad's `src`
  (`evidence/ticket-575/`):
  - unit, lost-then-list: "the list answered (at) but the stream is not
    heard: expected [ 'connected', null, 9000 ] to deeply equal [
    'lost', …(2) ]";
  - unit, event-after-loss: "expected 'connected' to equal 'lost'" (the
    list in between made it connected);
  - walk: the chip read `● connected`, `✗ lost: … HTTPParserError …`,
    `● connected`, after a list read answered 4 ms and 13 ms after `R`.
  The reconnecting, heard-again and 501 cases pass on main too, as they
  should (559's hold, and answers).
- 2027-01-02: seen in CI again, by the console lead. fde4edd's `test`
  job on macos-15-intel (job 164878095328) failed both of ticket 560's
  header-status cases, "at 800px, lost (garbled)" and "at 760px, lost
  (garbled)". Each timed out at 60 s with "the chip read: ● connected",
  and the stub logged the garbled `?events` and then list reads. That
  is the third runner (Ubuntu, macOS 15, Intel), and on Intel it failed
  at both widths.
- 2027-01-02: the first `--changed` run failed in integration at
  `test/integration/tui/host.test.ts:206` ("a dropped connection ...
  resumes on refresh once it is back"). After the proxy was restored
  and `R` pressed, the chip read `✘ lost: http://127.0.0.1:…: connect
  …`, not `● connected`. It was a stream first asked while the proxy was
  down: never answered, so under 559 it fails at once, spent. Before
  this ticket, R's read answering made the chip connected.
- 2027-01-02: the wake (decision 1282, with the console lead's three
  conditions). While a stream waits to be asked again, Shem answering a
  read ends the wait early, as that wait's own try, at most once a wait.
  In the terminal it is `HttpOptions.wake`, which `tracked`'s hold calls
  (`httpTracked` wires them). In the web it is `feeds`' `wake`, which
  the backend's proxy calls on every upstream answer.
  `test/integration/events-wake.test.ts`, for both readers: every
  `?events` answers 503 and the waits are 5 s. With reads answering
  every 20 ms, the tries run out in under 5 s, `?events` is asked
  exactly 1 + 3 times, and the end is lost. Once Shem is back, one read
  has the stream heard within 2 s. (Superseded below: wakes only after a
  try with no answer.)
- 2027-01-02: the wake, narrowed. 574's walk then read `✗ lost` at
  once for a 502 and a 503, not `◌ reconnecting`: the page's first
  burst of reads woke every wait, and the five tries were gone within a
  second. A read answering is news only after a try that Shem did not
  answer at all (no status). After a 5xx or a cut Shem did answer, so no
  wake is armed, in `make`'s wait or the feed's (`failed.status ===
  null`). The case's upstream now answers the first `?events` and cuts
  it, gives no answer to the tries after, and holds `back()` open. The
  waits are 50 ms, then 5 s three times. With reads every 20 ms, the
  terminal's tries run out in under 5 s, with `?events` asked
  1 + 2 × 4 times (an unanswered try is sent twice, ticket 398), ending
  lost; the feed's stay within that. Back, one read has the stream heard
  within 2 s, with one more ask. Fail-first on this branch's first
  commit (`evidence/ticket-575/fail-first-wake.txt`): all four fail,
  "Operation timed out after '1s'", "expected 'reconnecting' to equal
  'connected'" twice, and "the page's stream ends once the feed's tries
  are spent: expected undefined to not equal undefined".
- 2027-01-02: the scope grows, by the console lead (the refresh part of
  ticket 599). host.test:206 still failed with the wake. The stream
  there is first asked while Shem is down, so it is never answered and
  spent at once, with no wait to wake, the same shape as the garbled
  case. Only asking again tells the two apart, so a spent stream is now
  parked, not ended, and the user's refresh asks it again (decision
  1282).
  - `ShemClient.following(scope, round)`: each round's output is
    `Heard`, and a spent stream is one `Lost` with why, then parked
    until a wake (`ShemClientShape.wakes`; `tracked` keeps them, and
    `scopedEvents` wakes them on close, to an empty ask). The ask again
    is `events(scope, since)`, with no waits left, so the gap is named
    (`resumed`, and on the page `sseEvents`' open).
  - `RefreshStreams`, a silent Command in `coreLayer`, calls
    `tracked.refresh()`. R runs it on the list, the overview, the actor
    detail and the live views. The list's R is now its own message,
    `ActorListMessage.RequestedRefresh`, in `listKeys` and the
    terminal's gate keys, since `RequestedLoad` is also what every
    write's invalidation sends.
  - The seven call sites, each matching `Heard` and `Lost` with
    `followed`: `actor-list.ts` `arrivals` (Lost: nothing), `events.ts`
    (Lost: `LostStream`), `event-tail.ts` `batches` (Lost:
    `LostStream`), `overview.ts` `defectsOn` (Lost: `LostEvents`; a
    round after a loss sends `HeardEvents` with its first event, which
    clears the note), `actor-detail.ts` `turnsOf` (Lost: nothing), and
    `live.ts`' feed and `created` (Lost: nothing).
  - A fixture bug, not an expectation change: host.test's own proxy
    (`proxyTo`) did `res.writeHead` without flushing, so `?events`
    through it was never answered until an event. Shem's `serve.ts`
    flushes at once (line 116), and the proxy now does too
    (`res.flushHeaders()`). The trace, with logging added for it and
    then removed: the stream's first ask was sent and never answered
    before `proxy.drop()`, so it was spent at once ("connect
    ECONNREFUSED"). After `restore()`, R ran `refresh` with one stream
    parked, and it asked with `since`, but the answer sat in the proxy,
    and only the list's reads answered. The case's expectations are
    unchanged, and it passes.
  - Two unit stories that send R now settle the new request with
    `s.resolve(RefreshStreams, Component.noop)`, one line each, with
    what they assert unchanged: `overview.test.ts` ("j and k move over
    the defects, Enter opens the actor; R reads the counts again") and
    `first-slice-detail.test.ts` ("the detail's rules: a tab resets the
    scroll, a refresh or a turn reads it again").
  - `test/unit/following.test.ts`, on the helper: spent, then `Lost`; a
    wake refused, then `Lost` with the new reason; a wake answered, the
    events in order, asked since the first loss. Twenty reads ask
    nothing, one `Lost` is said once, and refreshes while an ask is out
    ask nothing more. A parked stream ends when its client's scope
    closes. Over the terminal's client, a first ask refused is spent at
    once; reads with Shem back ask nothing and the chip stays lost; a
    refresh asks once, reads connected, and names the gap.
  - `events-lost-first.walk.ts` now also asserts that R asked the
    garbled stream again, once, and that the chip stays lost. Fail-first
    on this branch's first commit
    (`evidence/ticket-575/fail-first-refresh-walk.txt`): "R asked the
    stream again, once".
- 2027-01-02: the burst case, in `test/unit/events-down.test.ts`:
  every `?events` answers 503, with waits of 400 ms. Thirty reads answer
  while the stream waits, and 150 ms later it reads reconnecting, asked
  once; a second later, asked at most three times. Fail-first with the
  wake armed after every try
  (`evidence/ticket-575/fail-first-burst.txt`): "the burst woke no wait:
  expected [ 'lost', 3 ] to deeply equal [ 'reconnecting', 1 ]".
- 2027-01-02: the chain's `--changed` failed at host.test:208 (the same
  case, two lines on) in 55 ms, with the chip reading `✘ lost: …connect
  …`. It passed 6/6 alone, so it was a race in the test's settle, with
  two causes. First, with the fixture flushing, the stream is answered
  at the start, so the drop is a cut (status 200), and its first wait
  (1 s) is not one a read wakes. R after `restore()` found it there,
  and neither a read nor the park ended it. Second, a woken stream's ask
  is a subscription, which `settledIo` doesn't wait for (it waits for
  fetches and Commands), so the check could land before the answer.
  Before this ticket the read itself said connected, and there was no
  race.
- 2027-01-02: the fix (decision 1282, with the console lead's three
  conditions).
  - A refresh wakes every waiting or parked stream, whatever its last
    try (`HttpOptions.wake`'s `byReads` says which a read may wake).
  - `tracked.refresh` completes once each stream it woke has Shem's
    answer (`Outcomes`: opened, resumed, reconnecting after a failed
    try, or spent), bounded by `REFRESH_MS`. So `RefreshStreams` is in
    flight until then, and a settle sees the answer.
  - The cases, in `test/unit/following.test.ts`:
    - A stream waiting 30 s after a cut is asked again by a refresh at
      once. The refresh is not complete while that ask waits on the
      fixture, and it is complete once the fixture answers, reading
      connected.
    - With no answer, the refresh completes at `REFRESH_MS` and leaves
      the stream reconnecting.
    - In the overview's story, while a refresh is in flight and kept
      unsettled, a move and a second R are handled.
  - Fail-first on the WIP commit before this
    (`evidence/ticket-575/fail-first-refresh-wait.txt`): "the wait (30
    s) was ended: the stream asked again: expected 1 to equal 2", and
    the bound case fails there too (no `REFRESH_MS`).
- 2027-01-02: the runs on the branch rebased onto 87b6a50b1.
  - r575: `--changed origin/main` passed (exit 0).
    `--properties --changed origin/main` failed on the web on WebKit
    tier (exit 1; see the next entry). Ticket 560's case, 10 times
    under the suite lock, passed 10/10. The tier repeat queued after it
    was stopped by me while it still waited for the lock, so it never
    ran (exit 143); it was superseded by the file-level loop below, as
    `--repeat` repeats whole tiers only.
  - r575b: `--properties --changed origin/main` passed (exit 0),
    WebKit included. Then, under the suite lock, 20 times: `npx vitest
    run --project integration test/integration/tui/host.test.ts -t 'a
    dropped connection'`. All 20 exited 0, each "2 passed | 4 skipped".
- 2027-01-02: the WebKit red in run r575 (`--properties --changed
  origin/main`, branch at rebase onto 87b6a50b1). The web on WebKit
  tier ran from 00:44:29 for 513 s (runner pid 82142) and failed 27
  of 153 cases in 12 of 34 files; Firefox in the same run passed
  146/146 (00:40:16, 253 s). The failed cases: actor-tabs (1280x800,
  760x900 Agent), actors-list (ticket 520 lacking type; 1280px beside
  detail), connect (1120px; plus afterAll 30 s hook timeouts at lines
  38 and 165), dialog-frame (501 behind the stub; afterAll 60 s at
  line 30), dialog-reason (local, production, 501, Interrupt),
  events-shop (1120x900; 1440x900 on Golem), frame (760, 800, 1280,
  1366), header-status (800px reconnecting; 760px gap), overview
  (local), shop (sidebar counts; planted test app; 1440x900 tabs;
  760x900 headers; 1120x900 rows; afterAll 60 s at line 17),
  table-heads-shop (Actors list at 1120x900), walk.walk (planted dead
  control; #549 late control; #572/#588 traces; overflowOf at 800px;
  a key that writes).
  - Common step: vitest printed 26 errors for the 27 cases (4 are whole suites'
    hooks); 25 of the 26 come from pages that stopped answering. 12 say "the
    dead-control probe's click settled" or "load": "still waiting after 60 s;
    page ...: its state unread: the page did not answer in 2 s"
    (test/system/web/walk.ts:176), which is why nearly all took 66 to 74 s. 5
    say "browserContext.newPage: Target page, context or browser has been
    closed". 4 are afterAll hook timeouts, servers' stop() waiting on those
    pages. 3 planted walk.walk cases got that timeout message in place of the
    one they match, and the #572/#588 case found no trace folder for its planted
    timeout. So the WebKit pages stopped answering across parallel workers, and
    the browser was then closed.
  - One is different: overview.walk "local: counts match shem actors"
    failed in 6355 ms on `dead controls: a "empty"` at first load
    (walk.ts:479), a content finding, not a timeout. It passed in the
    rerun, so it is not repeatable from this run; it could be the same
    starved browser drawing an unfilled row, but that is unverified.
  - No walk traces: local runs keep none unless
    `SHEM_CONSOLE_WALK_ARTIFACTS=1` is set, and `test-results/walks/` is
    empty. No WebKit crash report in ~/Library/Logs/DiagnosticReports
    for 00:44 to 00:53; the only ones there are postgres at 00:48:20
    (a process started 00:25:53; the console's tests use no postgres)
    and golem at 00:54:33, after the tier ended.
  - The machine: the run held the suite lock for the whole tier. No
    other locked suite overlapped it: 12356 (`node test/run.mjs`)
    started at 00:52:40 and queued, and 36506 started at 00:55:01.
    Unlocked runs by other sessions can't be ruled out (a wt589
    `vitest run --project web` was running at 00:57).
  - Against it: rerun r575b, on the same code, passed the whole
    `--properties --changed origin/main` with exit 0, WebKit included;
    frame.walk 13/13 and connect plus table-heads-shop 15/15 passed on
    WebKit alone before it. CI on main 939f686 (572 in, 575 not) shows
    no such pattern on Ubuntu WebKit x64 or arm64: only the 760px and
    800px garbled cases, which are 575's.
  - What this shows, and what it doesn't: the failures share one step,
    WebKit pages that stopped answering and then a closed browser, not
    a wrong page. That the cause lies outside 575 is not proved: with
    no trace and no crash report, a page busy in 575's new code can't be
    excluded from this run alone. It did not recur in one whole rerun.
  - Where it went: ticket 609 (filed on main at 2311c743e) owns the
    stopped pages and the missing local traces. The overview outlier is
    the fixed 400 ms probe that ticket 589 replaces.
