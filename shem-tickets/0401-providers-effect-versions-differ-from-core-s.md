---
id: 401
title: "Providers' effect versions differ from core's"
state: open
kind: bug
area: [core, provider-golem, provider-cluster, provider-cloudflare]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: []
resolution: null
closed_by: null
---

## Problem

On main (5c0c4b15a), core is on effect 4.2.3 (ticket 189's move), but
Golem is on 4.0.0, and Cluster and Cloudflare are on 4.1.2. Each
provider depends on core by `file:../shem`, so a provider's process can
load two copies of effect: the provider's own, and the one core resolves.
This was read from ticket 327's landing tree on 2026-12-30, where every
install matched its own lockfile (installed-check.py), so the
difference is in the lockfiles, not a stale install.

Two copies are harmless only if no value made by one is read by the
other. A Schema, a Context tag, a Cause or an Exit that crosses between
them can fail an `instanceof` or a tag lookup, or be misread, without
any error naming the cause.

## Expected

Each provider runs one copy of effect, core's, or the copies never
exchange a value. Whichever holds is shown by a check, not assumed.

## Plan

1. Find whether any provider's bundle or test loads two copies of
   effect, and whether a value crosses between them: Schema, Context
   tags, Cause, Exit. Read each provider's resolution (its
   node_modules, core's dist imports) and each bundle (Golem's
   generated component, Cloudflare's worker).
2. If a value crosses, it is a soundness fault: rank it with the fault
   tickets and fix it there.
3. If none crosses, it is a pinning change: each provider on core's
   effect, or a check that they stay apart, each done with its own full
   runs.

## Done when

- Step 1's finding is logged here, with the files read.
- Either the fault is fixed with a test that fails on two copies, or
  the providers are pinned (or checked apart), each landed with its
  own full run.

## Log

- 2026-12-30: filed tickets-only (the coordinator), from the installed
  versions of ticket 327's landing tree. Not ticket 327's or 189's
  scope; ranked by step 1's finding.
