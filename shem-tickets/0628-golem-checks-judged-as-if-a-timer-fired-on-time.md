---
id: 628
title: "Golem: a sweep of every setup and live check for a judgement that assumes a timer fired on time"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Four tickets have hit one flaw under load today: 607, 618's three
checks and 627. In each, a check judged as if a timer had fired when it
was meant to. Under load the timer fired late, and the check failed
although the code kept its rule. 618's sweep looked for feeds written at
fixed intervals. It missed 627's, a record written once from a
`setTimeout`.

## Plan

Sweep once more, wider. Cover every script that the Golem package's
`test.sh` runs in its setup part and its live parts, and the modules
they import. Look at every `setTimeout`, `setInterval` and `sleep`,
and at test.sh's own `sleep`s, for a judgement that assumes the timer
fired on time:

- a record, answer or event written from a timer, judged as if written
  when it was due;
- a deadline or an elapsed time measured from when a timer was meant to
  fire, not from the event's own write;
- an order assumed from two timers.

Each one found either judges from the event's own write, as in
decisions 1416 and 627's fix, or is listed here with why it is safe
(for example: a poll loop that only paces its looks, a guard that only
stops a hang, a bound on the code under test that is its own contract).
A mutant is added for each fix where one is cheap.

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e at the coordinator's
  word, after ticket 627.
