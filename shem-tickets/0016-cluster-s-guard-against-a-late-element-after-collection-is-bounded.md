---
id: 16
title: "Cluster's guard against a late element after a call record is collected is bounded"
state: closed
kind: bug
area: [provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 398, 400]
resolution: fixed
closed_by: 7769115
---

## Problem

Ticket 10 made Effect Cluster collect a call's `ShemCall` record once its
caller has the end. An element overtaken by its stream's end that arrives
after a restart then found no record and created one with no end
(`adversarial-drop307`). The fix keeps the last 64 collected handles in
the store key `~ended-calls` and drops an element for one of them. An
element that arrives after 64 more calls have ended still recreates a
record that never ends.

## Expected

An element for a call that has ended is dropped however late it arrives,
with storage still bounded.

## Plan

Make the record's creation, not an element, the only thing that opens a
call: an element for a handle with no record is dropped, if every record
is created before any element can arrive (check that order on every
path: a call's start, a receipt's submit, a restart's resend). If some
path needs an element to create the record, carry the call's start in
that element so a missing start can be told from a collected call.

## Done when

A test ends more than 64 calls, then delivers a late element for the
first, and sees no record created; `adversarial-drop307` still passes;
the bounded list is gone or its bound no longer matters.

## Log

- 2026-12-10: Fixed. The caller opens a call's record (`~call/<handle>`)
  in `invoke`, before the invocation is sent, on every path that makes
  one (a call from Effect code, a receiving call, a receipt's submit); a
  restart's resend re-sends an outbox whose call already has its record.
  A `ShemCall` entity that finds no record treats the call as collected
  and drops every element or end that comes for it, however late. The
  `~ended-calls` list is gone (removed from the store as the provider
  starts). `test/ticket16.ts` ends 70 calls after holding the first
  call's late element, restarts, delivers it, and sees no record made; it
  failed before. `adversarial-drop307` still passes. The website's known
  bugs line is removed.
