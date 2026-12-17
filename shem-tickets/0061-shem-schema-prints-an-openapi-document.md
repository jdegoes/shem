---
id: 61
title: "shem schema prints an OpenAPI document of the HTTP surface"
state: open
kind: feature
area: [http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Shem's HTTP surface (guides/http.md) has no machine-readable description, so
API tools and generated clients cannot use it; `encore gen openapi`, `convex
function-spec` and `golem output-schema` offer one
(research/shem-cli-landscape.md).

## Expected

`shem schema` prints `list --json` as one document, and `shem schema
--openapi` an OpenAPI 3.1 document of the application's routes: each method
and function's POST, create, submit and attach, request and response bodies
from the Schemas, NDJSON streams, the statuses and their bodies, and the
`Idempotency-Key`, `Prefer` and `Trigger-At` headers.

## Plan

- Generated from the definitions, as `Http.handler` routes them; also exported
  as `Http.openApi(...definitions)` so a server can serve it.
- Validate with an OpenAPI validator in the test.

## Done when

- The document validates, and each route in it is answered as described by
  `Http.handler` in a test.
- Documented in guides/http.md and guides/cli.md.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
