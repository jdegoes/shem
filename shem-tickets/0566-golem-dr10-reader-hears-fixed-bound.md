---
id: 566
title: "Golem: DR-10's wait for the reader's answer after its resume is a fixed 5 s, not judged by progress"
state: closed
kind: test
area: [provider-golem, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-02
decisions: []
resolution: fixed
closed_by: agent-a823
---

## Problem

In ticket 494's live row (the shared part on a fresh server, 330 ok),
`scripts/deletion-replay.mjs`'s DR-10 failed:

> no answer within 5000 ms of the resume (it answered 200 "interrupted"
> 14162 ms after the resume); the waiter, Interrupted before it: status
> Running pending 0 retries 0 error null

The waiter did hear interruption, as DR-10 requires, 14.2 s after its
resume. DR-10 waits for that answer `READER_HEARS`, a fixed 5 s from
the resume: the reader's next take (`CALLER_RENEW`, 1 s) plus Golem's
replay of the reader and the answer's way back, measured at 485 ms on
a quiet machine and allowed 4 s. Golem's replay of the waiter under the
shared part's load took longer. Ticket 494 does not change that wait.

Evidence: `/Users/john/.tmp/agent-a823-logs/t494/live-c/`
(`shared.log`, `shared-server.log.gz`).

## To do

- Judge the wait by the waiter's and its inbox's own progress, as
  decision 1089's waits are (`scripts/creations.mjs`'s `untilOwn`): it
  gives up only once they have logged nothing for `READER_HEARS`.
- Fail-first: the wait as it is fails a replay made slower than 5 s that
  keeps logging, and the new one passes it.

## Fix

- `scripts/creations.mjs` gains `answerOwn(answer, bound, own)`: the
  answer, or "no answer" once `own`'s agents have logged nothing for
  `bound` ms (`ownDeadline`, decision 1089).
- DR-10 waits for the waiter's answer with it, `READER_HEARS` (5 s)
  from the last record of the waiter, its call's pool inbox or the
  call's router, not from the resume.
- `scripts/creations-check.mjs`'s answer-progress case: an answer
  1.2 s in, its own agents logging every 100 ms, is taken with a 300 ms
  bound, and with none of their records "no answer" comes at the bound,
  not before. Its mutant `answer-fixed`, the wait as DR-10's was (a
  fixed race with its bound), fails it: "an answer 1.2 s in, its own
  agents logging every 100 ms, not taken: no answer within 300 ms".
- Its live row: `deletion-replay.mjs` alone on a fresh server, under
  the suite lock at load 29 (2027-01-02 00:04): exit 0, 12 ok. DR-10's
  waiter answered 1976 ms after its resume. Server log kept in
  `/Users/john/.tmp/agent-a823-logs/t566/live/`.

## Log

- 2027-01-01: filed by agent a823 from ticket 494's live row.
- 2027-01-01: fixed offline (agent a823): `answerOwn` and its
  answer-progress case, the fixed form caught. Its live row is queued.
- 2027-01-02: closed by agent a823: the live row passed.
