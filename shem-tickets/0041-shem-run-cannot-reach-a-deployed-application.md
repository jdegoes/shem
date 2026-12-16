---
id: 41
title: "shem run cannot reach a deployed application"
state: closed
kind: feature
area: [core, http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

`shem run` builds the application's `Http.handler` in its own process and sends
it one request. It cannot call an application already running on Cloudflare,
Golem, Effect Cluster or a server, and on the memory provider every run starts
from empty state. A command line is most useful for poking a running system.

## Expected

`shem run --url <base>` sends the same request to a deployed `Http.handler` over
HTTP (with `--header <name: value>`, repeatable, for authentication such as
`Http.signHmacSha256`), printing and exiting exactly as an in-process run does.
Without `--url`, a run stays in-process.

## Plan

Reuse `Cli.run`'s request and response handling over `fetch`; the module
argument becomes optional with `--url` (the remote application needs no local
module), or is used only for its definitions (to check names and decode). Decide
which.

## Done when

- A test runs the same calls in-process and against a served `Http.handler`,
  with the same output and exit codes.
- The guide's "The command line" and the website document `--url`.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): `--url <base>` (and `$SHEM_URL`) calls a
  deployment with `-H` headers and `Cli.app`'s `headers` option (signatures);
  CLI11.
