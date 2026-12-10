---
id: 19
title: "Golem's router answers 409 where Http.handler answers 404 or 400"
state: open
kind: bug
area: [http, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401]
resolution: null
closed_by: null
---

## Problem

`shem-golem/README.md` ("Not yet"): the router checks method, argument
and key only for actor types its own component hosts, and cannot tell
whether a created id exists. For another component's actors, and for a
`create:` id never created, what `Http.handler` answers 404 or 400 comes
back 409 (interrupted). Golem's CLI callers (`ShemCall`'s `invoke` and
`stream`) also cannot pass a key, interrupt or send elements; the router
can.

## Expected

The same statuses as `Http.handler` for every actor type the
application hosts, and for an id never created.

## Plan

Record each created id where the router can look it up (the creation
already goes through the router or `host`), and give the router the
signatures of every component's actor types (the cards in `golem.yaml`
already list them). For the CLI callers, decide whether to give them the
router's options or document the CLI as a debugging surface only, and
record that decision.

## Done when

An `http-statuses` check covers another component's actor and a
never-created id, answering as `Http.handler`; it failed before.
