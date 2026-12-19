---
id: 114
title: Runners accept any failure as a catch, and some catches have no recorded evidence
state: open
kind: test
area: [provider-golem, core, provider-cluster, provider-cloudflare, tests]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: [510]
resolution: null
closed_by: null
---

## Problem

**Two mutant runners count any refusal as the catch.** Both Golem static
gates, on main (dd81c2e2), judged a mutant caught when the gate refused
the mutated source for any reason:

- `code/shem-golem/scripts/creator-gate.mjs:44`, 3 mutants:
  `awaited-create`, `awaited-inbox`, `reap`.
- `code/shem-golem/scripts/inspection-gate.mjs:87`, 9 mutants: `listing`,
  `inspect`, `calls`, `queued`, `events`, `history`, `routed-calls`,
  `refusal-dropped`, `open-verifier`.

Neither ran a control first, so a source already refused, or a mutant
refused by another rule than the one it was written to break, counted as
caught. A gate that threw counted as a failure, not a harness error.

**Seven mutant checks on main whose catches have no recorded output.**
Each claims a catch, and no run's output of that catch was kept (for the
last two, only DECISIONS says so). Locations checked in dd81c2e2:

- `code/shem/test/inspection-gate.ts:123-141` (GATE3, its loop at
  132-140): a mutant of `Http.handler` per route class.
- `code/shem/test/properties/stream-order.ts:237-241` (ORDER462, 4
  mutants); decision 462's entry (DECISIONS.md about line 13390) says
  "four mutants caught".
- `code/shem/test/gen-try.ts:89`: the gen-try gate's mutant (a fixed site
  in `test/adversarial57.ts` put back).
- `code/shem/test/properties/types-grammar.ts:867` (A3's count of mutants
  refused, run as the original or run otherwise; its verdict at 869).
- `code/shem-cloudflare/test/cli-local.mjs:202` (CLI-CF8's mutant:
  workerd's line as it is fails `shem output-schema`).
- `code/shem-cluster/test/forwarded-order.ts:193-201` (the mutant: a
  check that ignores duplicates keeps the duplicated control); only
  DECISIONS.md about line 13391.
- `code/shem-golem/scripts/creator-checks.mjs:120`
  (`creator-bound-below-p50`); only DECISIONS.md about lines 13493-13496.
  It needs a Golem server (`SHEM_GOLEM_HTTP`, `SHEM_GOLEM_API_URL`; run
  by `test.sh`'s shared part).

## Expected

A mutant runner judges each mutant by the rule it targets, after a
control, and tells harness errors from verdicts. Every claimed catch has
a run's output on record.

## Plan

1. One runner for both gates, `code/shem-golem/scripts/mutant-runner.mjs`
   (decision 510). A gate's `refusals(text)` gives `{ rule, text }`.
   - The gate on the source as it is, every rule.
   - Control: the unmutated source has no refusal of any rule a mutant,
     or the self-test, is judged against. Otherwise no mutant is judged:
     `harness error - <gate>-control`, exit 2.
   - Each mutant names its rule and is caught only by a refusal of that
     rule; other rules' refusals are said and do not count. A mutant
     whose text is not in the source, or a gate that throws, is a harness
     error (exit 2).
   - `<gate>-wrong-target`: one mutant judged against another rule must
     be "not caught". Judged only after the control passed.
2. Each mutant's rule:

   | Gate | Mutant | Rule |
   | --- | --- | --- |
   | creator | `awaited-create` | `trigger-only` |
   | creator | `awaited-inbox` | `trigger-only` |
   | creator | `reap` | `no-reap` |
   | creator | wrong target: `reap` | `trigger-only` |
   | inspection | `listing` | `after-gate:restActors` |
   | inspection | `inspect` | `after-gate:inspectOne` |
   | inspection | `calls` | `after-gate:callsRoute` |
   | inspection | `queued` | `after-gate:queuedCalls` |
   | inspection | `events` | `after-gate:eventsRoute` |
   | inspection | `history` | `after-gate:historyOne` |
   | inspection | `routed-calls` | `routed-nothing-first` |
   | inspection | `refusal-dropped` | `refusal-returned` |
   | inspection | `open-verifier` | `gate-run` |
   | inspection | wrong target: `open-verifier` | `after-gate:restActors` |

   Reasons: each class mutant inserts that class's answer before the gate,
   so its rule is that answer's call where the gate has not run (it also
   trips `route-nothing-first`, shared by all six, which would not tell
   them apart). `routed-calls` answers in `routed` before the dispatch
   (it also trips `after-gate:callsRoute` and `get-in-dispatch`; the
   gate's comment names "in `routed` before the dispatch"). Dropping the
   refusal breaks `refusal-returned`, and with it puts every answer in
   `inspectionRoute` outside the gated span. The open verifier replaces
   the gate call, so `gate-run`; the refusal is still returned after it,
   so no answer moves out of the gated span, which makes
   `after-gate:restActors` a rule it does not break. The `reap` mutant
   leaves every use of the creator's client a trigger.
3. Run each offline check above once, alone, and record its lines here.
   `creator-bound-below-p50` waits for the next Golem window.
4. The first runs (Log) showed two of the seven judging their mutants by
   any wrong answer: ORDER462 (any answer the oracle refuses) and A3
   (any tsc error). The coordinator ruled them fixed here, in the same
   shape as the gates:
   - ORDER462 (`stream-order.ts`): `wrongs` classifies a wrong answer by
     kind (the end early, an element twice, something after the end, out
     of order, otherwise wrong). Each mutant names its kind: "end does
     not wait", the end early; "heard twice", an element twice; "heard
     after the end", something after the end; "out of order", out of
     order. After a control (the unmutated model hears all cases right),
     a mutant is caught on a case wrong by its kind alone; a case wrong
     by any other kind, or a crash, is a harness error (exit 2). "heard
     twice" is now the one bug it names (an element already heard is
     heard again when re-sent); before, it heard every arrival as it
     came, so it was out of order too. The wrong-target self-test judges
     "heard after the end" against an element twice: not caught.
   - A3 (`types-grammar.ts`): a control (every original compiles, or no
     mutant is judged). A refused mutant's expected diagnostics
     (`a3Expected`) are tsc's exact list, in its order: each entry's
     code, line and column, marked `own` (exactly one: the mutation's
     own refusal), `cascade` (follows from it) or `position` (the
     position's own body, once types are lost), each with its reason.
     The own entry's column must fall in the mutated expression's span
     on line 6: where the mutant is written (for "Actor.implement,
     registered", the initializer of `const X = <mutant>`) and each `X`
     token's own column, not the call around it. Any other list, or an
     own column outside the span, is a harness error. A mutant listed as
     refused but accepted fails; one not listed must run as the
     original, or be at a documented limit (the 4 `Object.assign`
     copies). The table is written from discovery compiles
     (`SHEM_TYPES_A3_CODES=1`, tsc only, nothing judged; the suite's
     compile now keeps each diagnostic's column). The wrong-target
     self-test judges id/renamed at `TestRuntime.invoke` (own TS2322)
     against TS2345 at its own column, counted only if it was refused
     by its own list.
   - The 12 definition mutants tsc refuses only downstream (Log) are
     listed apart (`a3Downstream`, exact lists, no own entry) and print
     as a known cause naming ticket 115: neither catches nor harness
     errors.
   - Both manifests' `oks`: stream-order 7 to 9 (its control and
     wrong-target), types-grammar 7 to 10 (its control, wrong-target and
     the known cause's line).

## Done when

- Both gates print a control, a verdict per mutant by its rule, and the
  wrong-target self-test "not caught", recorded below.
- Each of the seven checks has its run's output recorded below, or (for
  `creator-bound-below-p50`) a run at the next Golem window.
- ORDER462 and A3 print a control, each mutant judged by its named
  wrong answer or expected diagnostic, and a wrong-target self-test "not
  caught", recorded below.

## Log

- 2026-12-19: runs on dd81c2e2 with this patch as first written (before
  plan step 4), each once and alone, at
  nice 19, load 3.6 to 4.6, no other test process. Logs are in
  `/Users/john/.tmp/t32-env/t114/`; builds of `code/shem`,
  `shem-cluster` and `shem-cloudflare` (reinstall, typecheck, build)
  passed first.
  - `creator-gate.mjs` (`creator-gate.out`), exit 0, 6 ok, 0 not ok:
    `ok - creator-gate`; `ok - creator-gate-control: the unmutated
    source has no refusal of the 2 rules judged (trigger-only,
    no-reap)`; `awaited-create` and `awaited-inbox` `caught by its rule
    trigger-only` (lines 1868 and 1871, `c.create(...)` and
    `c.makeInbox(...)`); `reap` `caught by its rule no-reap` (line
    1964); and `ok - creator-gate-wrong-target:
    creator-gate-mutant-reap (rule no-reap) judged against rule
    trigger-only: not caught`.
  - `inspection-gate.mjs` (`inspection-gate.out`), exit 0, 12 ok, 0 not
    ok: the gate; the control over its 9 rules; each class mutant caught
    by `after-gate:<answer>` at line 4418 (each also refused by
    `route-nothing-first`); `routed-calls` by `routed-nothing-first` at
    line 4464 (also `after-gate:callsRoute`, `get-in-dispatch`);
    `refusal-dropped` by `refusal-returned` (also five `after-gate:`
    rules); `open-verifier` by `gate-run` alone; and `ok -
    inspection-gate-wrong-target: inspection-gate-mutant-open-verifier
    (rule gate-run) judged against rule after-gate:restActors: not
    caught`.
  - GATE3 (`gate3.out`, `node test/run.mjs test inspection-gate`), exit
    0, 3 ok, 0 not ok. Its control is GATE1 (the unmutated handler),
    and its five mutants are one line: `ok - GATE3 a mutant of
    Http.handler skipping the gate for one route class (listing,
    inspect, calls, events, history) fails that class's check, and only
    its`.
  - gen-try (`gen-try.out`), exit 0, 10 ok, 0 not ok, among them `ok -
    the gen-try gate passes shem's src and test, and fails its mutant (a
    fixed site put back)`; the mutant must give exactly `["finally
    around a yield*"]`.
  - ORDER462 (`stream-order.out`), exit 0, 7 ok, 0 not ok. The control
    (46 cases, 4 receivers) passed, and the four mutants: `"end does not
    wait"` (1 element, the end first, as emitted, re-send none), `"heard
    twice"` (1, the end last, as emitted, an element again before the
    end), `"heard after the end"` (1, the end first, as emitted, an
    element again before the end), `"out of order"` (3, the end first,
    reversed, re-send none), each `is caught`. The oracle's catch is any
    wrong answer, not a named one.
  - A3 (`types-grammar-a3.out`, `SHEM_TYPES_ONLY=A3`), exit 0, 2 ok, 0
    not ok: `# A3: 68 mutants; 44 refused by tsc, 20 accepted and run as
    the original, 0 accepted and run otherwise; 4 at documented limits`,
    no original refused (its control); a refusal by tsc is any error.
  - Cluster forwarded-order (`forwarded-order.out`), exit 0, 6 ok, 0 not
    ok: the duplicated control refused `more than once`, the spliced one
    `spliced runs`, and `ok - forwarded order: mutant, a check that
    ignores duplicates keeps the duplicated control`.
  - Cloudflare `cli-local.mjs` (`cli-local.out`), exit 0, 8 ok, 0 not ok,
    among them CLI-CF8, whose mutant must fail `/matches no shape/`.
  - `creator-bound-below-p50`: rerun at the next Golem window (it needs a
    Golem server).
- 2026-12-19: A3's measurements, each tsc only and alone at nice 19 (logs
  in `/Users/john/.tmp/t32-env/t114/`).
  - `a3-codes.out`: all 68 originals compile; 24 mutants accepted, 44
    refused, every diagnostic on line 6; 31 with one diagnostic, 13 with
    two or three.
  - Defect in a mutant: "methods replaced" was
    `{ ...i1, methods: i2.methods }`, and an implementation has no
    `methods` (tsc: TS2551, "Did you mean '_methods'?"), so it was
    refused for naming a field that does not exist and tested nothing.
    Fixed to `{ ...i1, _methods: i2._methods }`, the field an `ActorImpl`
    declares for its methods (its one-turn handlers live in a closure,
    in no field). Measured again (`a3-codes-2.out`, its 4 cases): refused
    at register by TS2353 alone (`_methods` excess: `AnyActorImpl`, the
    public parameter type, declares no `_methods`, so it prevents
    swapping methods into a copy), and at host by a cascade TS2345 then
    that TS2353. The case count is unchanged.
  - Ordering: tsc orders one line's diagnostics by column, and an
    enclosing call (`Effect.provide`, `Actor.client`'s pipe) starts left
    of the mutant, so in 9 of the 13 multi-diagnostic cases a cascade or
    position entry comes first. The coordinator replaced "own first" by
    the column rule above (exactly one own entry, its column in the
    mutated expression's span), with the span reading for
    `const X = <mutant>` above.
  - `a3-codes-3.out` (with columns): 32 refused mutants have their own
    refusal in the span. 12 have no diagnostic in it: renamed and the
    other's methods at "TestRuntime.invoke of its method" (TS2345 at
    column 77, the start of `Actor.idFor(…)()`), at "Actor.implement,
    registered" (TS2345 at 174 or 180, the start of `Actor.idFor(X)()`;
    after a position TS2345 at 159 for the other's methods, narrower),
    and at "Actor.client, hosted D1" (TS2345 at 49, `Effect.scoped`'s
    argument: an unmet `ActorAvailable` requirement). The coordinator
    ruled them a known cause, not catches: ticket 115, a design question
    for John.
- 2026-12-19: the judged runs after plan step 4, each once and alone at
  nice 19, load 3.7 to 5.3, no other test process, after a rebuild of
  `code/shem` (`shem-build5.out`, exit 0).
  - ORDER462 (`stream-order2.out`, `node test/run.mjs test
    properties/stream-order`), exit 0, 9 ok, 0 not ok, no harness error:
    `ok - ORDER462 control: the unmutated model receiver hears all 46
    cases right`; each mutant caught by its kind alone, "end does not
    wait" (the end early) on 27 cases, "heard twice" (an element twice)
    on 6, "heard after the end" (something after the end) on 16, "out
    of order" on 23; `ok - ORDER462 wrong-target: mutant "heard after
    the end" (something after the end) judged against an element twice:
    not caught`.
  - A3 (`types-grammar-a3-2.out`, `SHEM_TYPES_ONLY=A3`), exit 0, 4 ok, 0
    not ok, 1 `not ok ... # TODO` (ticket 115's known cause), no harness
    error: `ok - A3 control: every original compiles (68)`; `# A3: 68
    mutants; 32 refused by tsc at the mutant, 12 refused only downstream
    (ticket 115, a known cause), 20 accepted and run as the original, 0
    accepted and run otherwise; 4 at documented limits`; the A3 verdict
    ok; the 32 each refused by exactly its listed diagnostics, own
    column in its span; `ok - A3 wrong-target:
    id/renamed/TestRuntime.invoke/same (own TS2322 at 6:114) judged
    against TS2345 at 6:114: not refused`.
  - The whole `types-grammar` file (`types-grammar-all.out`,
    `node test/run.mjs test properties/types-grammar`), exit 0: A4, A1,
    A2, A3's control, verdict and wrong-target, and the three coverage
    lines ok, and A3's known cause `not ok ... # TODO`; the runner: `all
    9 passed (and 1 checks of known bugs marked TODO)`, the manifest's
    10 `oks` (a TODO line counts) met. Summary: 3195 programs compiled,
    1234 verdicts compared, 1176 agreeing, 46 at documented limits, 12
    disagreeing (the known cause).
