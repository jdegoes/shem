---
id: 7
title: "Cluster: a receipt never submitted waits rather than failing"
state: open
kind: bug
area: [provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

On Cluster, a receipt whose handle was never submitted waits (website
`providers/cluster.md`, Limits).

## Expected

It ends as it does on the other providers (to confirm what they do
first).

## Plan

Match the other providers' outcome.

## Done when

A parity test runs the case on memory and Cluster with the same outcome;
the Limits bullet is removed.
