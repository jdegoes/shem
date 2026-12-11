---
id: 32
title: Every provider keeps a receipt's record for ever, so storage grows without bound
state: open
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: [391]
resolution: null
closed_by: null
---

## Problem

A receipt (from `submit`, or HTTP `POST .../receipts`) can be attached
"any number of times", so every provider keeps the call's record for
ever. On memory, SQLite, Cluster and Cloudflare this is a row or a key;
on Golem it is a whole agent, which Golem keeps in memory for hours when
it is touched. One full run of the Golem tests left 19 receipt agents
(13 `rc-`, 6 `http-`), each holding only its call's end (the Golem
agent's report, decision 412). A long-lived application that submits
calls grows its storage without bound, on every provider.

## Expected

Bounded storage for a program that runs for ever, with the attach
guarantee stated exactly as kept: the same on every provider.

## Plan

A design decision first (John's): a retention after the end (say, as
Cloudflare keeps an end no caller took for 15 minutes, decision 411),
an explicit `forget` on a receipt, or both; then the same on every
provider, with a bookkeeping test that the store returns to its size.

## Done when

The chosen rule is in the guide and on the website, every provider keeps
it, and a test on each shows a submitted call's record gone after the
rule says so.

## Log

- 2026-12-11: opened from the Golem agent's leak measurements after the
  local server ran out of memory.
