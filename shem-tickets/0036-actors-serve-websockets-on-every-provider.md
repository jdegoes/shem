---
id: 36
title: Actors serve WebSockets on every provider
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-15
updated: 2026-12-15
decisions: [391, 471]
resolution: null
closed_by: null
---

## Problem

Shem streams today (methods and functions that emit and receive
elements, over HTTP), but a client cannot hold a WebSocket to an actor.
Live apps (collaborative documents, multiplayer games, chat) expect
sockets, and the home page's comparison concedes WebSockets with
hibernation to raw Durable Objects (decision 471).

## Expected

An actor's streaming methods can be served over a WebSocket on every
provider, with the same behaviour everywhere (decision 391); on
Cloudflare, idle sockets use WebSocket hibernation so an actor still
suspends to zero (decision 465).

## Plan

Design the mapping from a socket to Shem's streams (elements in,
elements out, end and interruption), then add it to `Http` and each
provider's routes; Cloudflare through its hibernation API.

## Done when

- A test on every provider holds a socket to an actor, streams both
  ways, and survives the actor suspending and resuming.
- The guide, the website's HTTP and Streaming pages, and the home page's
  Durable Objects comparison say so.
