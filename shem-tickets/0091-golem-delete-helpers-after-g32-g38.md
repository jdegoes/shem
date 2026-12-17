---
id: 91
title: "Golem: delete helper agents once Golem fixes G32 and G38"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503]
resolution: null
closed_by: null
---

## Problem

A TODO for Golem bugs (decision 503). On Golem 1.6.4 a call that arrives
while an agent is being deleted aborts the server (G32), and an RPC retry of
an awaited call to an agent that deleted itself re-creates it (G38). So Shem
does not delete its per-call helper agents on Golem. Each call leaves its
worker (`ShemFunction`), input agent (`ShemFunctionInput`) and inbox
(`ShemInbox`); a submitted invocation leaves its record; an earlier
revision's router leaves a `ShemSettler`; a kept call leaves a
`ShemWaker`. Shem's Golem provider also leaves one mover agent
(`ShemMover`) per ask to move an agent a deploy left behind. Removed with
the other helpers once Golem fixes G32 and G38.

An actor cannot delete a helper itself (G46: no host call deletes an agent),
so with deletion switched on each helper deletes itself at its closing gate.

## Done when

- A Golem release with G32 and G38 fixed is the one Shem targets.
- Helper deletion (`host({ deleteHelpers: true })`) is the default.
- The checks that print `skip - <check>: waits on Golem G32 and G38 (ticket
  91, decision 503)` run and pass, and the whole Golem suite passes with
  deletion on, on the fixed Golem.
