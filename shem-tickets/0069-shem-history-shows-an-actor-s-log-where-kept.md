---
id: 69
title: "shem history shows an actor's log where a provider keeps one"
state: open
kind: feature
area: [core, provider-golem, provider-cluster, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Replay-style debugging (Golem's oplog, Temporal's `show`, Restate's journal;
research/shem-cli-landscape.md) needs a history. Shem keeps snapshots, not a
journal, on memory, SQLite and Cloudflare; Golem keeps an oplog, and Cluster
may keep a journal.

## Expected

`shem history <actor> <key>` prints the actor's turns (input, outputs, state
after) where the provider keeps them (Golem's oplog read and mapped to Shem's
wires), and says plainly that the provider keeps no history elsewhere (exit 2
with the reason).

## Plan

- Golem: read the oplog through Golem's API (shem-golem's
  scripts/oplog-read.mjs is a start) and map entries to Shem wires.
- Cluster: check what its store keeps.
- Optionally an opt-in journal on SQLite (a store option) later; not in this
  ticket.

## Done when

- Golem's test reads a history after a few calls; the docs list which
  providers keep one.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
