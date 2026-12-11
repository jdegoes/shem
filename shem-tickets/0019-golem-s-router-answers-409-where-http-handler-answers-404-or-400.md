---
id: 19
title: "Golem's router answers 409 where Http.handler answers 404 or 400"
state: closed
kind: bug
area: [http, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401, 404]
resolution: fixed
closed_by: df3e2c3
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

## Log

- 2026-12-10: fixed. `host` takes `remote`, the definitions of actor
  types other components host; the router serves those and the hosted
  ones as `Http.handler` serves the definitions it is given (method,
  argument, key and constructor checked), and answers 404 for any other,
  as one `Http.handler` is not given. A created id is asked of its agent
  (`exists`, a new method of every actor agent): its creation has come,
  even if its actor could not start (as memory keeps a created id); one
  never created is 404 for a call, a submission and a re-attachment.
  `never-created-http` (it answered `409 409 202 409`) and
  `http-statuses-other-component` (it answered
  `409 409 409 200 409 202`) failed before and pass. For the CLI callers,
  proposed: keep them a debugging surface, not a client
  (`shem-golem/README.md`, "Not yet"; for the merge's decision entry to
  record): Shem's clients on Golem are Effect code, in a worker or through
  the router, which carries keys, interruption and elements.
