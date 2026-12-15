---
id: 37
title: A Postgres store
state: open
kind: feature
area: [core, provider-sqlite, provider-cluster]
assignee: unassigned
created: 2026-12-15
updated: 2026-12-15
decisions: [471]
resolution: null
closed_by: null
---

## Problem

Shem keeps state in memory, a SQLite file (`ShemProvider.sqliteStore`,
and Effect Cluster's shared SQLite file), Durable Objects' storage or
Golem's. Teams whose data already lives in Postgres asked for it first
(the home page's cold reads, decision 471).

## Expected

A Postgres-backed store, usable wherever SQLite is today: the
persistent provider, and Effect Cluster's message storage and runner
coordination, so several machines can share one database.

## Plan

Research how Effect's SQL packages (and Effect Cluster's own SQL
storage) reach Postgres; implement Shem's store on it; run the provider
property suites against a local Postgres.

## Done when

- The provider and Cluster property suites pass on Postgres.
- The guide, the Providers pages and the home page's provider list name
  it.
