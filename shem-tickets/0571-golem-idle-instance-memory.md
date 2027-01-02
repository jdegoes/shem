---
id: 571
title: "Golem: whether an idle agent instance's memory is released, and when"
state: open
kind: test
area: [provider-golem]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 328 measured about 95 MiB of the Golem server's RSS for each
durable agent instance a call makes: a new actor's agent, and its
waker (decision 1291). Each kind's peak was its settled end, 10 s on,
so the run did not show whether Golem keeps an idle instance's memory
for good or releases it, under its own limit or after a time. That
decides what a waker costs, and so whether decision 1291's "no change"
is cheap.

## To do

- On a fresh server, make N new actors (each with its waker), then
  read the RSS over time with nothing running, and after more new
  actors than Golem's instance limit allows live.
- Record what is released, when, and the setting that governs it, in
  ticket 328's numbers.

## Rank

Design, after the open fault tickets, as ticket 328.

## Log

- 2027-01-01: filed from ticket 328's step 3 (agent a823).
