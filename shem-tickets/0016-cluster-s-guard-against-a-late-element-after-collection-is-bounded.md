---
id: 16
title: "Cluster's guard against a late element after a call record is collected is bounded"
state: open
kind: bug
area: [provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 398]
resolution: null
closed_by: null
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
