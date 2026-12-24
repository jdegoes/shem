---
id: 130
title: "deploy-nothing-held-after takes its reference from the noisiest sample, so a quiet deploy fails it"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: []
resolution: null
closed_by: null
---

## Problem

scripts/deploy-check.mjs's deploy-nothing-held-after bounds each request
after the deploy by a reference: the most that a router request during the
deploy, not held by Golem, took (less twice its lag). That maximum of a
noisy sample can fall low. In landing-deploy-4 it was 466 ms (router #164),
and 8 of 40 requests after the deploy, the longest 533 ms, failed a check
that is meant to find held requests, not slow ones.

Evidence:
/Users/john/.tmp/t32-env/helper-move/landing-deploy-4.log:7297.

## Expected

The reference is what a router request costs in steady state, so only a
request that is held past it fails.

## Plan

Take a per-method reference from at least 20 steady-state router requests
before the deploy (the twins already give the lag), and bound each request
after the deploy by it plus twice its lag.

## Done when

- The check uses the steady-state reference, with an offline case of
  landing-deploy-4's numbers passing.
- A mutant that holds a request after the deploy is still caught live.
- The deploy part passes alone.
