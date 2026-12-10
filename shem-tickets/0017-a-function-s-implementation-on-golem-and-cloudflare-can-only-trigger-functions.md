---
id: 17
title: "On Golem and Cloudflare a function's implementation can only trigger functions"
state: open
kind: bug
area: [provider-golem, provider-cloudflare]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401, 402]
resolution: null
closed_by: null
---

## Problem

A function's implementation runs in a Golem `ShemFunction` worker agent,
or in a Cloudflare function object. Since decisions 401 (Golem) and 402
(Cloudflare) each builds the function's Layer over a provider of its own
that offers only `triggerFunction` and `implemented`; every other
provider operation (calling or creating an actor, calling another
function, submitting, attaching) is a defect saying it is not offered
there. Before, there was no provider at all. On memory, SQLite and
Cluster an implementation can use the whole client API.

## Expected

An implementation running on Golem or Cloudflare can use every provider
operation, as on the other providers.

## Plan

Golem: give the worker the provider `host` builds for actors (calls
through Golem RPC to the hosting agents). Cloudflare: give the function
object the provider the Worker builds over the actors' objects
(decision 402). Keep `triggerFunction` and `implemented` as they are.

## Done when

A Golem test and a Cloudflare test each have a function implementation
call an actor, create one, call another function, and submit and attach
a receipt; each failed before and passes.
