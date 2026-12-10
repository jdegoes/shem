---
id: 9
title: "Cloudflare: function calls run in the calling actor's object"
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

Function calls run inside the calling actor's Durable Object, so a long
call cannot outlive it (website `providers/cloudflare.md`, Limits).
Elsewhere a function runs on its own.

## Expected

A function call runs independently of its caller's object.

## Plan

Run function calls in their own object or Worker invocation.

## Done when

A test shows a long function call completing after its caller's object
is evicted; the Limits bullet is removed.
