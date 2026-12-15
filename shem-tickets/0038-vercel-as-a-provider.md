---
id: 38
title: Vercel as a provider
state: open
kind: feature
area: [core, http, docs]
assignee: unassigned
created: 2026-12-15
updated: 2026-12-15
decisions: [471]
resolution: null
closed_by: null
---

## Problem

Developers who ship on Vercel cannot tell where Shem fits (the home
page's cold reads, decision 471). Shem has no Vercel provider, and the
Effect ecosystem's own answer for the web tier (Effect's HTTP and UI
packages rather than Next.js) is not yet settled for Shem.

## Expected

Shem runs on Vercel: functions as Vercel functions, and actors kept
durably (on a store Vercel can reach, such as Postgres, ticket 37, or a
partner service), with the same behaviour as other providers (decision
391).

## Plan

Research first: what Vercel offers for long-lived and stateful work
(functions, queues, cron, storage); whether the Effect ecosystem's
go-to web stack is Effect HTTP with Effect UI rather than Next.js; and
what a Shem app on Vercel looks like. Then design the provider.

## Done when

- A research note settles the stack and the design.
- The provider passes the provider property suite.
- The guide and Providers pages document it.
