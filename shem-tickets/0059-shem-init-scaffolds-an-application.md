---
id: 59
title: "shem init scaffolds an application"
state: open
kind: feature
area: [core, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Starting a Shem application means copying an example by hand: definitions,
implementations, a `Cli.app` module, package.json's `"shem"` field, and a
provider's files (golem.yaml, a Worker entry). `golem new`, `wash new` and
`encore app create` start a project in one command
(research/shem-cli-landscape.md).

## Expected

`shem init [dir] [--provider memory|sqlite|cloudflare|golem]` writes a small
working application (a counter actor and a greeting function), its tests, its
package.json (with `"shem": {"app"}`), and, for Cloudflare or Golem, the files
`shem deploy` uses, then prints the next commands.

## Plan

- Templates kept in the shem package and tested by generating each and running
  its tests.
- Refuse a non-empty folder unless `--force`.
- Golem's template pins effect to the Golem Effect SDK's version (4.0.0
  today).

## Done when

- A test runs `shem init` for each provider into a temp folder, installs,
  builds, and runs `shem call` against it (Golem and Cloudflare in their
  packages' tests).
- The website's quick start uses it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
