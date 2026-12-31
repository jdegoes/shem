---
id: 438
title: "Console: the integration and web tiers run their files one at a time"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1126]
resolution: null
closed_by: null
---

## Problem

`code/shem-console/vitest.config.ts` sets `fileParallelism: false` on
the integration, web, parity, golem and acceptance projects. So the web
walks run one file after another (400 s under `npm test`, and 614 s on
Firefox and 543 s on WebKit under properties), and so does integration
(254 s). This is on a machine with many cores and 128 GiB. Nothing
records why each project is serial. It may be shared ports, a shared
`shem dev` or fixture, or timing budgets measured under load.
Unverified.

## Expected

Each tier runs its files in parallel where they share nothing. Files
that do share something are named, with the reason, and run apart. The
timing tiers stay serial, since their budgets assume an idle machine.

## Plan

- For each project, find what a file shares: ports, the throwaway
  server, the fixture, the test lock, the browser.
- Give each file its own server or port where it shares one.
- Turn on file parallelism, with a worker count chosen from
  measurement.
- Races aren't flakes: run each parallel tier 10 times with `--repeat`
  under the suite lock before turning it on. Each failure is a finding
  with its own ticket, never a retry.

## Done when

- The integration and web tiers run in parallel and pass 10 of 10 under
  `--repeat`, with the logs kept in evidence.
- Each tier's time before and after is in the Log, from the runner's
  `passed in N s` lines.
- A file that must stay serial is listed, with its reason, in the
  config.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: filed by the console's lead after John's review of where
  the build's time goes (decision 1126).
