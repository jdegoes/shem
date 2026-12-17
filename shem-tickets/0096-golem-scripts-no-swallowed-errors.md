---
id: 96
title: "Golem checks never swallow a failed request's answer"
state: open
kind: test
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: []
resolution: null
closed_by: null
---

## Problem

Several of `code/shem-golem/scripts/*.mjs` turn a failed request into a quiet
default (`.catch(() => undefined)`, an empty list). A check that hides its
own setup failure reports the wrong cause: in ticket 32's server run three
new checks failed on their own setup, and one hid the failing answer so the
cause could only be guessed.

## Plan

Add a `scripts-check` rule refusing a bare `.catch` that drops its error in
`scripts/*.mjs` (an allowed catch must log or rethrow, or carry a stated
reason), with a mutant, and fix every existing swallow so a failed request
prints its status and body.

## Done when

- The rule and its mutant are in `scripts-check`, which `test.sh`'s setup
  part runs.
- No script swallows a failed request's answer.
