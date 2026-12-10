---
id: 8
title: "Cloudflare: an evicted object resends its outbox late"
state: open
kind: bug
area: [provider-cloudflare]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

An evicted Durable Object sends its stored outbox again only when a wire
or its alarm next wakes it (website `providers/cloudflare.md`, Limits).

## Expected

A non-empty outbox is sent promptly after eviction.

## Plan

Set an alarm whenever the outbox is not empty.

## Done when

A Miniflare test evicts an object with a pending outbox and sees it sent
without another wire; the Limits bullet is removed.
