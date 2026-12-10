---
id: 12
title: "One place that lists what differs between providers"
state: closed
kind: docs
area: [website, docs]
assignee: docs-0e
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: fixed
closed_by: null
---

## Problem

Provider differences are scattered across each provider page's Limits
section (decision 391 asks for one explicit place for the differences
that cannot be fixed).

## Expected

A "What differs between providers" section on the Providers overview
lists every difference that remains, each marked as a bug with its
ticket or as a platform limit; provider pages link to it.

## Plan

Write the section from the working repository's inventory
(`research/shem-provider-differences.md`), linking tickets 1 to 11;
update it as tickets close.

## Done when

The section exists, the website builds with no broken links, and each
provider page links to it.

## Log

- 2026-12-10: the Providers overview's "What differs between providers"
  section lists the platform limits and the known bugs (tickets 1 to
  10); each provider page's Limits section links to it. Closed in the
  commit that adds this ticket folder.
