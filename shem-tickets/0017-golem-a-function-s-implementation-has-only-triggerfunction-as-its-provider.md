---
id: 17
title: "Golem: inside a function worker the provider offers only triggerFunction"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401]
resolution: null
closed_by: null
---

## Problem

A function's implementation runs in a `ShemFunction` worker agent. Since
decision 401 the worker builds the function's Layer over a provider of
its own that offers only `triggerFunction` and `implemented`; every other
provider operation (calling or creating an actor, calling another
function, submitting, attaching) is a defect saying it is not offered in
a worker. Before, the worker had no provider at all. On memory, SQLite,
Cluster and Cloudflare an implementation can use the whole client API.

## Expected

An implementation running on Golem can use every provider operation, as
on the other providers.

## Plan

Give the worker the provider `host` builds for actors (calls through
Golem RPC to the hosting agents), keeping `triggerFunction` and
`implemented` as decision 401 made them.

## Done when

A Golem test has a function implementation call an actor, create one,
call another function, and submit and attach a receipt; each failed
before and passes.
