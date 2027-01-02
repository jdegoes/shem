---
id: 632
title: "core: properties/policy's retry-and-timeout case reached two attempts in 250 ms under load, not three"
state: open
kind: bug
area: [core, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Main's full verdict for core (agent-459, at 11b40c7f4, under core's
lock from 03:46 EST on 2027-01-02, beside Cloudflare's verdict and
Cluster's suite). No open ticket held it.

`npm run properties`' `properties/policy` failed one of its 87 cases:

```text
call: policy retry and timeout, callee always fails, key given,
sqlite, fault none
why: the outcome is timed out, not error; 2 distinct keys reached the
callee (2 attempts), not 3
```

The case retries an always-failing callee (attempts of 10 ms,
`ATTEMPT_MS`) under a 250 ms timeout (`TIMEOUT_MS`), and expects the
retries to run out, three attempts and an error, before the timeout.
Inference, not shown: under load, two attempts took the whole 250 ms,
so the timeout ended the call first. The check's expected outcome
depends on the machine's speed, where its model should say which of
the two the schedule reaches first from what happened.

Kept in `code/shem/evidence/ticket-632/`: `properties-policy.log.gz`
(the failure's output) and `suite-core-properties.log.gz`.

## To do

- Judge the case by what its attempts did: an error if the schedule
  ran out before the timeout fired, timed out if not, from the
  attempts' recorded times. Fail-first under load, with a mutant.

## Log

- 2027-01-02: filed by agent-459, from main's full core verdict.
