---
id: 66
title: "shem inspect shows an actor's state"
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

When an actor misbehaves the first question is what it holds, and nothing
shows it: its state is private behind its methods. John decided `inspect`
shows the raw state, encoded with the actor's state Schema (decision 495).
Restate's `state get` and Temporal's `describe` are the analogues
(research/shem-cli-landscape.md, Patterns 3 and 4).

## Expected

`shem inspect <actor> <key> [--json]` prints one actor: its state as JSON
(encoded by its implementation's state Schema, as its snapshot is), its mode,
its open calls and routes, its timers and its pending outbox, read-only. A
route on every router (admin-gated, as ticket 65 settles) serves it; in
process the provider is read directly.

## Plan

- A provider capability `inspect(actorType, id)` returning the snapshot's
  parts; the state is encoded with the hosted implementation's state Schema,
  so the server (which has the implementation) encodes it, and the CLI prints
  JSON whether in process or over `--url`.
- An actor never created: `no actor "a" with key "k"` (404), as calls say.
- Editing state stays out (it would bypass methods); a later ticket if ever
  wanted.
- Cloudflare reads the object's storage; Golem the agent's snapshot through a
  `ShemCall`-style read; Cluster its store.

## Done when

- The provider property suite checks that inspect after a sequence of calls
  shows the state the interpreter predicts, on every provider.
- test/cli.ts checks the command; documented in guides/cli.md and
  guides/http.md.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
