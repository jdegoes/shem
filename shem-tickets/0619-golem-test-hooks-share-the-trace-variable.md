---
id: 619
title: "Golem: the x-shem-test-* hooks are gated by the trace variable, so turning on tracing in production lets any client stall or fake-busy routers"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-a19f
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Every test hook of shem-golem's routers and agents is read only when
`traced()` holds. That is `process.env[traceVariable(scope)] === "1"`,
where the variable is `SHEM_GOLEM_TRACE`, or `SHEM_GOLEM_TRACE_OTHER`
for the `other` scope (`src/shem-golem.ts`, where `traced` is
defined). The same variable turns on request tracing, the
`x-shem-trace` header that a user may want in production to debug.

Main's `src/shem-golem.ts` reads 32 such hooks, for example:

- `x-shem-test-stall`, `x-shem-test-stall-first` and
  `x-shem-test-stall-deliver`.
- `x-shem-test-unpolled` and `x-shem-test-die`.
- `x-shem-test-fail-invocation` and `x-shem-test-trap-invocation`.
- `x-shem-test-poll-fail`.

Ticket 604 adds `x-shem-test-busy` on the same gate, and 605 adds it
to the receipts route. So a user who sets `SHEM_GOLEM_TRACE=1` to see
traces also lets any client that reaches the router do any of these:

- stall a router;
- fake a router's liveness while it is busy;
- fail or trap an invocation;
- hold sends.

The hooks are test settings. They should be named and switched as one,
like Cluster's `SHEM_CLUSTER_PROBE_STARVE_FOR_TESTING`, and tracing
should stay tracing.

Found while answering a review question on ticket 604. This is
pre-existing, so it holds neither 604 nor 605.

## Expected

- The hooks are read only under a variable of their own, named as a
  test setting: for example `SHEM_GOLEM_TEST_HOOKS_FOR_TESTING`, and
  its `_OTHER` form for the other scope.
- Tracing under `SHEM_GOLEM_TRACE` adds the trace header and nothing
  else.
- shem-golem's own test app sets both variables. A user's component
  sets neither unless the user asks for it, and the docs say what
  each one does.

## Plan

- Give the hooks their own gate (`testHooks()`) beside `traced()`.
  Move every `x-shem-test-*` read, and every other test-only branch
  that `traced()` now guards, onto that gate. Keep the trace header on
  `traced()`.
- Add the variable to the test app's `golem.yaml` and its cards' env
  reads.
- Fail-first: with tracing on and the test variable off, a request
  carrying a hook's header must change nothing. For example,
  `x-shem-test-stall` must not stall the router: its trace shows no
  stall step, and its poll comes at the usual pace. The same request
  with the test variable on must stall. The check runs against main's
  gate and fails there.
- A mutant that reads a hook under `traced()` again must be caught by
  that check.
- Document both variables in the Golem README, the guide and the
  website's Golem page.
- The other providers, under decision 391: Cluster and Cloudflare gate
  their test hooks the same way, each by a variable named as a test
  setting that tracing or any other flag does not turn on (Cluster's
  `SHEM_CLUSTER_PROBE_STARVE_FOR_TESTING` is one). Any of their hooks
  that rides on another flag is moved in this ticket, with the same
  fail-first and a mutant.

## Done when

- No `x-shem-test-*` hook, and no other test-only branch, is read
  under the trace variable alone, with the check and its mutant.
- The test app and the docs name the test variable.
- No Cluster or Cloudflare test hook is read under a flag other than
  its provider's test variable.

## Log

- 2027-01-02: filed by agent-a19f from the coordinator's review of
  604's busy hook. Taken after 605.
- 2027-01-02: scope widened to Cluster's and Cloudflare's test hooks
  (decision 391), on the coordinator's word.
