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

`shem schema --openapi` prints an OpenAPI 3.1 document of the application's
routes: each method and function's POST, create, submit and attach, request
and response bodies from the Schemas, NDJSON streams, the statuses and their
bodies, and the `Idempotency-Key`, `Prefer` and `Trigger-At` headers.
`shem schema` without a format is a usage mistake that names `--openapi`,
and `shem list --json` for Shem's own description: `list --json` already
prints every definition as one document, so a second spelling of it would
be an alias.

## Plan

- Generated from the definitions, as `Http.handler` routes them; also exported
  as `Http.openApi(definitions, options?)` so a server can serve it (behind
  its own verifier: no router serves it by default, decision 487).
- Validate with an OpenAPI validator in the test.

## Done when

- The document validates, and each route in it is answered as described by
  `Http.handler` in a test.
- `Http.openApi` is in Shem's guide (code/shem/src/shem/README.md) and on the
  website's HTTP page with an example (AGENTS.md: every public function is
  documented in the commit that adds it).
- Documented in guides/http.md and guides/cli.md.

## Spec

**Form.** `shem schema --openapi [--url <base>]`. It reads the module's
definitions and prints one document; it builds no Layer and sends no
request. `--openapi` names the format, leaving room for others later (an
AsyncAPI document for streams, say); with none, `shem schema` is a usage
mistake.

**The document** (OpenAPI 3.1, whose schemas are JSON Schema 2020-12, the
dialect `list --json` prints):

- `info`: `title` and `version` from the `package.json` nearest the
  module (its `name` and `version`), else `shem application` and
  `0.0.0`; `x-shem-version`, the Shem that wrote it.
- `servers`: `[{ "url": <base> }]` with `--url` (or `$SHEM_URL`), else
  none.
- One tag per actor, and `functions`. Operation ids are dotted and
  stable: `counter.create`, `counter.add`, `counter.add.submit`,
  `counter.add.attach`, `fn.greet`.
- `POST /<actor>` (create): body the constructor's argument (none for a
  singleton); 200 `{ "key": string }`.
- `POST /<actor>/{key}/<method>` (call): `key` a path parameter, a string
  whose description gives its forms (`arg:<JSON>`, `create:...`, `~`
  base64url) and whose example is the constructor's example as a key
  (encoded as `keySegment` writes it); body the argument as JSON, or none.
  200 the result as `application/json`, or, for a method that emits,
  `application/x-ndjson` whose schema is one line's: `{element}`,
  `{result}`, `{error}`, `{interrupted: true}` or `{defect}`.
- `POST /<actor>/{key}/<method>/receipts` (submit): 202 the receipt
  (`{actor: {actor, key}, method, handle}`, as `Invocation.receiptSchema`).
- `POST /<actor>/{key}/<method>/receipts/{handle}` (attach): no body;
  answers as the call does.
- `POST /fn/<name>`: as a method's call, without a key.
- A method or function that receives takes `application/x-ndjson`: one
  line's schema is `{argument}` (first, left out for none) or `{element}`.
- Headers, as parameters: `Idempotency-Key` on every call and submit;
  `Prefer` (`respond-async`) and `Trigger-At` (`date-time`, RFC 3339) only
  on a call that neither emits nor receives, whose 202 carries
  `Preference-Applied` and, with `Trigger-At`, its echo.
- Statuses per operation, with their bodies' schemas: 400 `{error,
  issues?}` (issues in Standard Schema's shape); 404 `{error}`; 409
  `{interrupted: true}` (call, attach); 422 `{error: <the error Schema>}`
  only where an error is declared; 500 `{defect}`. 405 is not listed
  (only `POST` operations exist).
- Each definition's `description` is its operation's `description`; Schema
  annotations (title, description, examples, default) stay in the JSON
  Schemas; examples follow ticket 60's rule, so `describe` and the
  document agree.

**Output.** stdout: the document, indented on a terminal and compact in a
pipe; stderr: mistakes as one `shem:` line. The same definitions print
the same bytes (keys in a fixed order), so the document can be committed
and diffed.

**Exit codes.** 0 printed. 2 a usage mistake: no `--openapi`, no module,
a module that does not load or is not `Cli.app`, `--url` that is not
http(s). 1, 3 and 4 do not occur.

**Providers.** One document for all: memory, SQLite and Cluster serve
`Http.handler`, and the Cloudflare Worker and Golem router answer the
same routes, statuses and words (tickets 5, 15, 18, 19 and 23, closed).
Known extras, not in the document: the Worker's own `POST /call`, and a
503 with `Retry-After` while its functions Layer builds
(`shem-cloudflare.ts`). With `--url` the module is still needed, as for
`list`. The same module described on every provider must give the same
document (a difference is a bug).

**`Http.openApi(definitions, options?)`.** The same document as a value,
for a server to serve under its own verifier (`Http.verified`, or
`Http.mounted` beside the API): routers do not list an application's API
to anonymous callers (decision 487). `options`: `title`, `version`,
`servers`.

**Refuses.** No format; `--idempotency-key`, `--at` (nothing is sent).

**Open questions.**

- Security: the document says nothing about `Http.verified`, since the
  definitions do not know of it. An option naming a header scheme
  (`securitySchemes`) could; not proposed yet.
- Streams: OpenAPI 3.1 cannot say "each line is one of these", so the
  line schema sits under the NDJSON media type with that said in its
  description. Whether OpenAPI 3.2's sequential media types (an
  `itemSchema`) fit better is **unverified**; check before building.
- Should the Worker's 503 be in the document as a provider note?
- `golem output-schema` (cited in Problem) describes Golem's CLI output,
  not an application's API (shem-cli-landscape.md, Golem); its analogue
  is ticket 79. `encore gen openapi` is this ticket's.

## Use cases

- A developer generates a typed TypeScript or Python client with an
  OpenAPI generator from `shem schema --openapi > openapi.json`.
- CI keeps `openapi.json` in the repository and fails when `shem schema
  --openapi | diff - openapi.json` differs, so an API change is reviewed,
  as `wrangler types --check` does for types (shem-cli-landscape.md).
- A developer imports the document into an API client or documentation
  viewer to try routes by hand.
- A coding agent with an OpenAPI tool reads the document to call a
  deployment's routes without Shem's CLI.
- An application serves `Http.openApi(...)` behind its verifier at
  `/openapi.json` for its partners.

## Help sketch

```text
DESCRIPTION
  print the application's HTTP surface as an OpenAPI 3.1 document: its
  routes, bodies (from the Schemas), headers and statuses

USAGE
  shem schema [flags]

FLAGS
  --openapi    print OpenAPI 3.1 (the one format; required)

INHERITED FLAGS
  --app module                  the application module (default:
                                $SHEM_APP, else "shem": {"app": ...}
                                in the nearest package.json)
  --url base                    the document's server (default:
                                $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

GLOBAL FLAGS
  --help, -h       Show help information
  --version, -v    Show version information

$ shem schema --openapi | jq -r '.paths | keys[]'
/counter
/counter/{key}/add
/counter/{key}/add/receipts
/counter/{key}/add/receipts/{handle}
...
/fn/greet

$ shem schema
shem: schema needs a format: --openapi (Shem's own JSON Schemas:
shem list --json)
shem: see 'shem schema --help'
(exit 2)
```

## Acceptance criteria

1. For test/cli-app.ts, `shem schema --openapi` exits 0 and prints a
   document an OpenAPI 3.1 validator accepts.
2. It has a path for each actor's create, each method's call, submit and
   attach, and each function, and no others.
3. For each operation, a request built from its examples, sent to
   `Http.handler`, answers a status the operation lists, with a body its
   schema accepts (200 or 202, and one 400, 404 and 422 case per kind).
4. `ticker count` answers `application/x-ndjson` with the line schema;
   `counter feed`'s request body is `application/x-ndjson`; neither has
   `Prefer` or `Trigger-At`; `counter add` has both.
5. 422 is listed only for operations with a declared error, its body's
   `error` that Schema (`"nope"` for `counter fail`).
6. Two runs print identical bytes; on a terminal it is indented, in a
   pipe compact.
7. `--url https://x.example` sets `servers`; without it there are none;
   no request is sent either way.
8. `shem schema` with no format, no module, a broken module or a
   non-http `--url`: one `shem:` line, nothing on stdout, exit 2.
9. `Http.openApi(definitions)` equals the CLI's document for the same
   definitions and package data.
10. The same test runs against the Cloudflare Worker (Miniflare) and the
    Golem router in their providers' tests, for at least one method, one
    stream and one function, with the same result.
11. Documented in guides/http.md, guides/cli.md and Shem's guide.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: Expected changed with the spec: `shem schema` needs
  `--openapi` (it no longer repeats `list --json`); Plan and Done when name
  `Http.openApi(definitions, options?)`, unserved by default (decision
  487), and its documentation in the guide.
