---
id: 20
title: "Re-attaching a receipt whose attach was interrupted waits for ever"
state: open
kind: bug
area: [core, receipts]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [385, 391, 402]
resolution: null
closed_by: null
---

## Problem

Reported by the Cloudflare agent for decision 402 and confirmed on
memory: when a caller interrupts an attached receipt, the receipt never
gets an end, so a later `attach` of the same receipt waits for ever.
Cloudflare now matches memory, and its check T15-CF5 expects the wait.
A wait with no end breaks decision 385 (every request gets exactly one
response; no silent waits).

## Expected

Interrupting an attached receipt interrupts the invocation, and the
receipt records that end, so every later `attach` ends interrupted at
once; or, if interrupting an attach only detaches, the invocation runs on
and a later `attach` gets its end. Decide which, record it, and make
every provider do it.

## Done when

A test on memory, SQLite, TestRuntime, Cluster, Cloudflare, Golem and
`Http.provider` interrupts an attach, re-attaches, and gets the decided
end without waiting; T15-CF5 asserts it.
