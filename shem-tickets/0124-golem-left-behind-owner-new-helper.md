---
id: 124
title: A Golem owner left behind by a move makes new helpers that speak the other protocol
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-22
updated: 2026-12-22
decisions: []
resolution: null
closed_by: null
---

## Problem

Found during ticket 32's unit move (an actor and its owned helpers move
as one unit, and stay behind together). An owner left behind by a
deploy's move (its manual update failed or was not applied within the
bound; the deploy exits agents-left) can still make new helpers:

- an actor whose wakers are all busy makes a waker at index n+1;
- a record's expiry re-arm makes a waker `rc:<handle>:p<N>`.

Golem creates a new agent on the current deployment's revision, so the
new helper runs the other Shem protocol and refuses its owner's
envelopes. A waker's refusal has no recovery, so that owner's timers or
expiry are lost for as long as it stays behind.

It only arises for an owner already left behind, after a deploy that
exited agents-left (exit 1).

## Fix

To be designed. Options to weigh, without compatibility code:

- the deploy refuses to lift its gate while any owner is left behind,
  until a later move succeeds;
- a left-behind owner refuses to make a new helper, typed and by name,
  instead of making one that can't serve it;
- or another way that keeps owner and helpers on one protocol.

## Done when

- The chosen fix is built and documented.
- A check makes an owner left behind take a new helper and shows no
  timer or expiry is lost (or that the refusal is typed), with a mutant.
- The full Golem suite passes.
