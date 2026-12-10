---
id: 10
title: "Storage grows for ever on Golem and Cluster"
state: open
kind: bug
area: [provider-golem, provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

Golem leaves each call's helper agents behind (website
`providers/golem.md`, Limits); Cluster's store and message storage keep
what they hold for ever (`providers/cluster.md`, Limits).

## Expected

Finished work's storage is collected.

## Plan

Delete helper agents when their call ends; collect finished entries from
Cluster's store and message storage.

## Done when

Tests show the helper agents and finished entries gone; the Limits
bullets are removed.
