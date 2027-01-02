---
title: Command line
description: Call an application's actors and functions from a shell with shem call, in process or against a deployment, and read the answer from stdout, stderr and the exit code.
---

The `shem` command calls a Shem application's actors and functions from a
shell. Each command is one route of the application's HTTP surface
(`Http.handler`): the target is spelled as the route's path, stdout is the
answer's body, and the exit code follows its status. So a command means
exactly what the same HTTP call means, in process or against a deployment
with `--url`. Use it to poke at actors while you develop, from scripts,
and from coding agents.

```sh
shem call counter '{"start":0}' add by:=2   # prints 2
shem call fn/greet name=Ada                 # prints "Hello, Ada!"
```

## A new application: `shem init`

`shem init` writes a small working application into a folder (the
working folder by default, made if missing), then prints the files and
the next commands. It never prompts, installs or builds, so a script or
a coding agent runs it as you do.

```sh
shem init hello
# hello/package.json
# hello/.npmrc
# hello/.gitignore
# hello/tsconfig.json
# hello/README.md
# hello/src/definitions.ts
# hello/src/implementations.ts
# hello/src/app.ts
# hello/test/app.test.mjs
# next:
#   cd hello && npm install && npm run build && npm test
#   shem call counter '{"start":0}' next
#   shem serve
```

The application is an actor `counter` (made with `{ start: number }`,
with methods `next` and `add`) and a function `greet`, in
`src/definitions.ts`, their implementations in `src/implementations.ts`,
and `src/app.ts`, the module without its provider:
`Cli.app([Counter, Greet], implementations)`. Its test calls each through
`shem` on memory. package.json's `"shem"` field names the module
(`./dist/app.js`) and the provider, so `shem call` there needs no flags.

`--provider` names where the application is meant to run: `memory`,
`sqlite` (the default, so keys `shem create` prints outlive a command),
`cloudflare` or `golem`. Every template writes the same module, so it
runs on any provider with `--provider`; the choice sets the default
(`memory`, `sqlite`, `cloudflare-local` or `golem-local`) and adds what
its deploy uses:

- `memory`, `sqlite`: nothing more; `shem serve` is their deploy.
- `cloudflare`: shem-cloudflare, esbuild, Miniflare and Wrangler, and
  `shem deploy cloudflare` among the next commands.
- `golem`: shem-golem and the Golem Effect SDK, and `shem deploy golem`.

`shem deploy cloudflare` and `shem deploy golem` write their own
config (`wrangler.jsonc`, `golem.yaml`) the first time, named after the
package. Shem is not on npm yet, so `shem` (and a provider's package) is
a `file:` dependency on the copy of Shem that ran `init`, installed as
a copy (`.npmrc` holds `install-links=true`).

```sh
shem init api --provider cloudflare --json
# {"dir":"/home/me/api","provider":"cloudflare","files":["package.json",
#  ...],"next":["cd api && npm install && npm run build && npm test",
#  "shem call counter '{\"start\":0}' next","shem serve",
#  "shem deploy cloudflare"]}
```

A folder that is not empty is refused, listing what is in it; `--force`
writes the template's files over those of the same name and leaves the
others. `--dry-run` lists the files and writes none, saying which it
would replace:

```sh
shem init .
# shem: . is not empty (package.json, src/); --force writes over the
#       template's files and leaves the others          (exit 2)
shem init --force --dry-run
# package.json   (replaces the file there)
# ...
```

`--name <package>` names the package (by default the folder's name,
made one npm takes). An unknown provider, a `dir` that is a file, a
name npm refuses, or `--app`, `--url`, `-H` or `--golem-server` exit
2; a write that fails exits 1 with `shem: cannot write ...` and the
files written before it, to remove.

## The application module

`shem` loads a module whose default export is `Cli.app`: the actor and
function definitions it serves, and the Layer that runs them, in one of
two forms.

- **Without its provider**, `Cli.app(definitions, implementations)`: a
  Layer that hosts every listed actor type and implements every listed
  function, and requires `ShemProvider` and nothing else. The command
  chooses the provider ([`--provider`](#choosing-the-provider---provider)),
  so the same module runs on memory, SQLite, Miniflare or a local Golem
  server.
- **With its provider**, `Cli.app(definitions, layer)`: the Layer
  provides the provider too, and the application always runs on it.

```ts title="app.ts"
import { Layer } from "effect"
import { ShemProvider } from "shem"
import * as Cli from "shem/cli"

const implementations = Layer.mergeAll(ShemProvider.host(counter, ticker), greet)

// without its provider: the command chooses it
export default Cli.app([Counter, Ticker, Greet], implementations)
// with its provider: always memory
// export default Cli.app([Counter, Ticker, Greet],
//   implementations.pipe(Layer.provideMerge(ShemProvider.memory)))
```

Either way a missing implementation does not compile, as `Http.handler`
requires each; nor does an implementation needing anything but the
provider in the first form (provide it inside the Layer). The Layer is
the same environment you would give a program; see
[Running a program](/docs/guides/running/).

The module is found in this order:

1. `--app <module>`;
2. the `app` of the [named target](#named-targets---target) in use;
3. the `SHEM_APP` environment variable;
4. `"shem": { "app": "./dist/app.js" }` in the nearest `package.json`,
   found walking up from the working folder and resolved against that
   file's folder.

```json title="package.json"
{ "shem": { "app": "./dist/app.js" } }
```

A built `.js` module always works. A `.ts` module works too, since Node
24 and later strip TypeScript types when they load a file, if its
relative imports name `.ts` files (`./greeter.ts`, not `./greeter.js`:
Node does not rewrite the specifier) and it uses only syntax that can be
erased (no enums, namespaces or parameter properties). Shem's own
sources use `.js` specifiers, so build them, or any module written that
way, first.

## Choosing the provider: `--provider`

A module without its provider runs on the provider the command
chooses, on every command that runs the application (`call`, `trigger`,
`submit`, `attach`, `create`, `try`, `serve`, `mcp`; `doctor` checks it):

| `--provider` | Runs on | Keeps |
| --- | --- | --- |
| `memory` | this process | nothing past the command |
| `sqlite` | `ShemProvider.persistent`, `.shem/store.db` | keys, timers |
| `sqlite:<file>` | the same, over that file | the same |
| `cloudflare-local` | a Worker on Miniflare | `.shem/cloudflare/` |
| `golem-local` | a local Golem server | that server's agents |

The choice is `--provider`, else the `provider` of the
[named target](#named-targets---target) in use, else the
`SHEM_PROVIDER` environment variable, else
`"shem": { "provider": "sqlite" }` in the nearest `package.json`, else
`memory` (`sqlite` for `serve`). `.shem/` is kept beside the
`package.json` that names the module, else in the working folder; a
relative `sqlite:<file>` is resolved against the working folder (the
flag, the variable), the target's file or the `package.json`.

```sh
shem create counter start:=5 --provider sqlite   # {"key":"create:4ad6..."}
shem call counter create:4ad6... next --provider sqlite   # 6, a later command
shem call counter '{"start":0}' add by:=2 --provider cloudflare-local   # 2
```

The same command prints and exits the same on every provider, fresh
keys and receipts' handles aside; any other difference is a bug.
`list`, `describe` and `schema` read the definitions only, so the provider does
not change them.

- **memory**: nothing outlives the command, and `create`, `submit` and
  `trigger` say so on stderr.
- **sqlite**: a timer fires only while some command, or `serve`, runs
  the application. A store a `serve` holds is refused, naming its URL
  (see [Serving](#serving-shem-serve)).
- **cloudflare-local**: the module is bundled as a Worker with
  `shem-cloudflare`'s `hostApp` and run on Miniflare, as
  `shem-cloudflare`'s tests run it. It needs `shem-cloudflare`, `esbuild`
  and `miniflare` installed beside the module, and implementations a
  Worker can run: one importing a Node module a Worker does not have
  (`node:sqlite`, `node:child_process`, ...) cannot be bundled, and the
  command says which import (exit 3). Alarms fire only while Miniflare
  runs. Its Durable Objects are SQLite-backed, as the config `shem
  deploy cloudflare` writes declares them (and as Cloudflare's Free plan
  requires), so a local run stores what production stores. A
  `.shem/cloudflare/` written by an earlier cloudflare-local, whose
  objects were key-value-backed, is refused (exit 2): a storage type
  cannot change once it exists, so move the folder aside
  (`mv .shem/cloudflare .shem/cloudflare.kv`) to start fresh, leaving
  its actors behind. `shem doctor` reports the same. The runtime's own
  diagnostics (workerd's `warning:`, `info:` and `debug:` lines, such as
  its NOSENTRY warnings) go to `.shem/cloudflare-runtime.log`, not to
  the command's stderr, so a command prints on stderr what it prints on
  memory. Anything else the runtime writes on stderr (an
  implementation's `console.error`, a failure) arrives as `shem`'s own
  note lines, `shem: workerd: <line>` (with `--json`,
  `{"shem":"workerd: <line>","kind":"note"}`), so stderr holds only the
  shapes the [Output reference](#output-reference) lists. The Worker's
  inspection routes (`shem inspect`, `shem actors`) are open to a command
  in process, and under `shem serve --provider cloudflare-local` follow
  `serve`'s rule: open bound to loopback, 403 with `--no-inspect`, and
  beyond loopback only through the module's `inspection` verifier.
- **golem-local**: the module is generated as a Golem component, as
  `shem deploy golem` generates it, into `.shem/local/golem/` (its own
  standalone `golem.yaml`, the app `<name>-local`, apart from the
  deploy's), deployed to a local Golem server with Shem's Golem deploy,
  and each request goes to its router. With `--golem-server <url>`, a
  running local server is reused and keeps its agents between commands
  (its HTTP API on port 9006, or the port of `SHEM_GOLEM_HTTP`). Without
  it, a throwaway server is started for the command on free ports and
  stopped after it, keeping nothing, said in a note. It needs the
  `golem` CLI and `shem-golem` installed beside the module, and
  implementations that run on the Golem Effect SDK's effect (4.0.0). It
  is slow: building and deploying take tens of seconds or more, said in
  a note with the time, so a build the server already runs (its hash,
  the deployment's version label, the one Golem reports for the server's
  current deployment) is not deployed again, said in a note;
  `serve --provider golem-local` pays the start once. A
  `golem` that does not run, a `--golem-server` that does not answer, a
  server that does not start or a deploy that fails is exit 3, saying
  which.
- **Cluster** is not offered: `--provider cluster` is a mistake that
  points at `shem-cluster`'s runners and `--url`.

A module with its provider runs on it: `--provider` is refused for it
(exit 2):

```text
shem: this module's Layer includes its provider; leave it out,
Cli.app(definitions, implementations), to choose one
```

And `SHEM_PROVIDER` and `package.json`'s `provider`, which are
defaults, are ignored with a note. A deployment runs on its own
provider, so `--provider` with `--url`, or with a target that has a
`url`, is a mistake (exit 2); `--provider` wins over `SHEM_URL`, as a
flag wins over the environment. An unknown name, `sqlite:` with no file,
and `--golem-server` without `golem-local` are mistakes too; a provider
that cannot start (Miniflare or `golem` missing, a bundle that fails)
exits 3.

## Usage

```text
shem call <target> [argument]        call; print the result
shem trigger <target> [argument]     send a call without waiting for it
shem submit <actor> <key> <method> [argument]
                                     call; print a receipt, not waiting
shem attach <receipt>                wait for a submitted call
shem cancel <receipt>                interrupt a submitted call
shem create <actor> [argument]       create an actor with a fresh key
shem actors <actor>                  list an actor type's live actors
shem methods <actor>                 list an actor type's methods and Schemas
shem modes <actor>                   list an actor type's modes and transitions
shem inspect <actor> <key>           show one actor: state, mode, calls
shem calls [<actor> [<key>]]         list the calls kept: receipts, timed
shem events [<actor> [<key>]]        follow calls as they are delivered
shem history <actor> <key>           one actor's turns, where kept
shem list [actor]                    list actors, methods and functions
shem describe <target> [method]      one target in full, with examples
shem schema --openapi                the HTTP surface as OpenAPI 3.1
shem try <target>                    call it with generated arguments
shem check -- <command...>           run a command on several providers
shem targets                         list the named targets (shem.json)
shem doctor                          check the setup; say what is wrong
shem completion <shell>              a shell completion script
```

`shem --help`, `shem <command> --help` and `shem help [command]` print
the usage on stdout and exit 0; `shem --version` prints Shem's version.
A mistake on the command line prints one line saying what is wrong, and
where the usage is (`shem: see 'shem call --help'`), and exits 2.

### The target

A target is an actor's method, `<actor> <key> <method>`, or a function,
`fn/<name>` (the name is everything after the first `/`). No actor name
holds a `/`, so the two never meet.

### The key

| Key | Meaning |
| --- | --- |
| `'{"start":0}'`, `'"alice"'` | the constructor's argument, as JSON |
| `null` | a singleton (an actor whose constructor takes nothing) |
| `arg:...`, `create:...` | a key as Shem prints it (a receipt, `create`) |

Any other word is refused; a bare word is shown quoted as a JSON string:

```sh
shem call counter alice next
# shem: the key "alice" is none of: ... a string key is quoted as
# JSON: '"alice"'          (exit 2)
```

### The argument

The argument has one form, or none:

| Form | Example | Sends |
| --- | --- | --- |
| a JSON word | `'{"by":2}'`, `-1` | the JSON |
| `@file` | `@arg.json` | the file's JSON |
| `@-` | `@-` | stdin's JSON |
| pairs | `text=hi by:=2` | `{"text":"hi","by":2}` |

In a pair, `=` gives a string (`version=1.0` stays `"1.0"`) and `:=` raw
JSON (`by:=2`, `tags:='["a"]'`); pairs are flat. Mixing forms, a name
given twice and an empty name are usage mistakes. A field the argument's
Schema does not name (`extra=1`) is dropped as the Schema decodes it,
not refused: that is a Schema's default for an object. A negative number is an
argument, never a flag: `shem call fn/double -1` prints `-2`. A word that
starts with `-` and is no JSON number, such as `-Infinity`, is read as
flags, and refused naming the whole word (`shem: Unrecognized flag:
-Infinity in command shem call`). `--` ends the flags.

### Options

| Option | Meaning |
| --- | --- |
| `--app <module>` | the application module (above) |
| `--url <base>` | call a deployment (default: `SHEM_URL`) |
| `-H`, `--header 'Name: value'` | send a header with `--url` (repeatable) |
| `--target <name>` | a [named target](#named-targets---target) (default: `SHEM_TARGET`) |
| `--idempotency-key <key>` | the call's key, for its implementation |
| `--at <time>` | `trigger` at an RFC 3339 time |
| `--json` | any command: its document as JSON (`list`, `describe`, `try`, `targets`, `doctor`, `serve`, ...), and `shem`'s own stderr lines as JSON ([Output reference](#output-reference)) |
| `--openapi` | `schema`'s format, OpenAPI 3.1 (required) |

## Output

stdout is the answer's JSON, indented when stdout is a terminal and
compact in a pipe. A void result prints `null`, as the wire carries it.
stderr holds an error, an interruption or a defect, each as one line of
JSON, and `shem`'s own messages, which start with `shem:`; what the
application and its provider log (a handler's defect, an `Effect.log`)
is one of them, a line each, `shem: <level>: <message>`. So
`2>/dev/null` leaves only results, and `| jq` reads them.

A streaming method or function prints one compact JSON line per element,
as it arrives, then its end:

```sh
shem call ticker null count to:=3
# {"element":1}
# {"element":2}
# {"element":3}
# {"result":"done"}
```

Elements and a `{"result": ...}` go to stdout. Any other end
(`{"error": ...}`, `{"interrupted": true}`, `{"defect": ...}`) goes to
stderr, and the exit code is 1, so a pipe sees only elements and the
result, and the exit code says whether it ended well. A reader that stops
early (`| head -1`) is not an error.

```sh
shem call ticker null count to:=3 | jq -r '.element // empty'
```

With `--json`, which every command takes, `shem`'s own lines on stderr
are JSON too, one object each, `{"shem": <the same text>, "kind": ...}`,
so a script tells a usage mistake from a call cut off without reading
words. stdout, the wire's bodies and the exit codes do not change:

```sh
shem call counter '{"start":0}' nxt --json
# {"error":"counter has no method \"nxt\""}
# {"shem":"counter has: next, add, fail, reset, feed; did you mean next?","kind":"hint"}
```

Every line each command writes has a JSON Schema: see the
[Output reference](#output-reference).

## Errors

Every Shem server names the part that is wrong: `no actor "nosuch"`,
`counter has no method "nosuch"`, `no function "nosuch"`. An argument or
key that does not decode is answered with `issues` beside `error`, in
Standard Schema's shape. With the module loaded, `shem` adds one line
saying what the application has, and the closest name to a typo:

```sh
shem call counter '{"start":0}' nxt
# {"error":"counter has no method \"nxt\""}
# shem: counter has: next, add, fail, reset, feed; did you mean next?
shem call counter '{"start":0}' add by=x
# {"error":"the argument does not match the method's Schema",
#  "issues":[{"message":"Expected number, got \"x\"","path":["by"]}]}
```

(The JSON is one line on stderr; it is wrapped here.)

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done: a result, a receipt, a call sent, an actor created |
| 1 | the call failed: an error, an interruption or a defect |
| 2 | a usage mistake (400 or 404 among them) |
| 3 | no application answered |
| 4 | not authorized (401 or 403) |
| 5 | not supported here (501) |
| 6 | `try` only: every call was unavailable, so nothing was exercised |

A usage mistake is in the command line, or names no actor, method or
function, or gives a key or argument that does not decode. No
application answered when it did not start (its Layer failed, or lacks
an implementation it lists, which only a JavaScript module can), `--url`
cannot be reached or the connection was lost, or what answered is not
Shem (a body that is not JSON, such as a gateway's error page). Not
supported here is a command the provider cannot serve, such as
[`shem actors`](#live-actors-shem-actors) on a Cloudflare Worker given no
API token: the router answers 501, and `shem` prints its
`{"error", "unsupported", "instead"}` and exits 5. A deployment that
answers an inspection command's `GET` with a Shem 405 runs a Shem from
before the inspection routes: exit 5 too, saying so.
`shem doctor` reports these conditions as checks instead: it exits 1
when a check fails, 2 for a mistake in its own command line.

A signal (Ctrl-C) ends `shem` with 130, as the shell expects, except
`shem serve`, whose normal end a signal is (0). Anything
unforeseen is said on stderr (`shem: failed unexpectedly: ...`, exit 1),
never on stdout.

:::tip[Scripts]
Because the exit code tells a result from a failure, chain calls with
`&&` and stop at the first one that fails; 3 tells a broken deployment
from a failed call.
:::

## Listing

`list` reads the module's definitions: each actor with its key's type
(`null` for a singleton) and each function with its signature, an
actor's methods (`list counter`), or one function (`list fn/greet`).

```sh
shem list
# counter { start: number }
# ticker null
# fn/greet { name: string } -> string
shem list counter
# next -> number
# add { by: number } -> number
# fail -> void, error "nope"
```

`--json` prints the same with each Schema as its JSON Schema (the JSON
the wire carries), so an agent can build a valid argument without
reading the source. `list` needs the module, also with `--url`: a
deployment has no listing route.

## Live actors: `shem actors`

`list` reads definitions; `actors` lists the actors of one type that
exist: created by `create`, or brought to life by a call to an `arg:`
key. Each key is printed as Shem prints keys, one per line, in key
order, ready to pass to `call`:

```sh
shem actors counter --url http://localhost:8787
# arg:{"start":0}
# create:7d7e3fe3-...
shem actors counter --json --limit 1
# {"actor":"counter","actors":[{"key":"arg:{\"start\":0}",
#  "created":"2026-12-16T10:00:00.000Z","active":"2026-12-16T10:05:00.000Z",
#  "turn":12}],"next":"arg:{\"start\":0}"}
shem actors counter --limit 1
# arg:{"start":0}
# stderr: shem: more: --after 'arg:{"start":0}'
```

| Flag | Meaning |
| --- | --- |
| `--limit <n>` | at most n actors (1 to 1000, default 100) |
| `--after <cursor>` | the page after this one: the `next` a page printed |
| `--json` | keys, `created` and `active` where kept, `turn`, and `next` |

Pages are in key order, so a cursor is the last key printed: following
`next` until it is `null` lists every actor that existed throughout
once. An actor created during a listing may or may not appear. Listing
creates and changes nothing; a type with none prints nothing (exit 0).
`fn/<name>` is refused (functions have no instances), and with the
module loaded an unknown type is refused with what the application has
(exit 2).

It reads the route `GET /<actor>` (see
[HTTP](/docs/guides/http/#inspection-routes)), which a router answers
only when given an inspection verifier: over `--url`, send its
credentials with `-H` or a named target's `headers`:

```sh
shem actors counter --url https://app.example.com \
  -H "Authorization: Bearer $SHEM_INSPECT_TOKEN"
```

A router without a verifier answers 403 and one that refuses the
request 401 (exit 4); `shem serve` bound to loopback answers without
one. Where each provider lists from:

- **Memory**: in process, only the command's own actors, so nothing (a
  note points at `serve`); under `serve --memory`, the server's.
- **SQLite**: the store's actors, `created` and `active` stored with
  each snapshot write.
- **Cluster**: any runner, from the store every runner shares, with the
  same times.
- **Cloudflare**: the account REST API's object list, each object then
  asked for its name and times (which wakes it); 501 without an API
  token.
- **Golem**: the component's `Shem<D>` agents, from one paged
  `workers/find` listing through Golem's REST API (at most 10,000 of
  the component's agents: beyond that, 501 unsupported, use `golem
  agent list` instead; `shem calls` the same), each one's `created` its
  `createdAt` and no `active` (Golem keeps no last-active time); 501
  without `cleanup`. An actor whose key is longer than an agent id
  allows (kept as a hash) is not listed.

## An actor type's methods: `shem methods`

`list` reads the module's definitions; `methods` asks a running
application which methods an actor type has, and their Schemas, so a
client or console can call them without the module. Each method is a
line, its name and signature as `list` writes one:

```sh
shem methods counter --url http://localhost:8787
# next -> number
# add { by: number } -> number
# fail -> null, error "nope"
shem methods counter --json --url http://localhost:8787
# {"actor":"counter","methods":[{"name":"next","result":{...}},
#  {"name":"add","argument":{...},"result":{...}}, ...]}
```

A result taking none reads `null`, the JSON it is sent as. `--json`
prints the route's body: each method's `argument` (left out for none),
`result`, and `emits`, `receives` and `error` where declared, as JSON
Schemas, the same as `shem list <actor> --json`. It wakes and changes
nothing, and every provider answers it alike, from the definitions it
serves. `fn/<name>` is refused (a function's signature is `shem list
fn/<name>`), and an unknown type is exit 2 (with the module loaded,
naming what the application has).

It reads the route `GET /<actor>?methods` (see
[HTTP](/docs/guides/http/#an-actor-types-methods)), behind the same
inspection verifier as `shem actors`: 401 or 403 exit 4. A deployment
from before the method list answers that route with its listing, so
the command exits 5 there, saying to redeploy. The `methods` tool of
`shem mcp` answers the same body.

## An actor type's modes: `shem modes`

`modes` asks a running application which modes the implementation it
hosts gives an actor type, and which transitions its `next` rules
state. Each mode is a line: its name, its kind (`data`, `call` with
what it calls, `machine`), and `->` its next where a rule states one;
a machine's own modes are indented under it:

```sh
shem modes order --url http://localhost:8787
# cart data
# paying call payment.charge -> {Paid: paid, Declined: cart}
# review machine -> paid
#   waiting data
#   checking call fn/card -> waiting
# paid data
shem modes order --json --url http://localhost:8787
# {"actor":"order","modes":[{"name":"cart","kind":"data","modes":[]}, ...]}
```

A type without modes prints none and says so on stderr. A move a
handler makes with `enter` is code, not a rule, so it is not shown.
`fn/<name>` is refused (a function has no modes), and an unknown type
is exit 2 (with the module loaded, naming what the application has).
It reads the route `GET /<actor>?modes` (see
[HTTP](/docs/guides/http/#an-actor-types-modes)), behind the same
inspection verifier as `shem actors`: 401 or 403 exit 4, and a
deployment from before the route (its listing's answer) exit 5,
saying to redeploy. It wakes and changes nothing, and every provider
answers it alike.

## One actor: `shem inspect`

`inspect` shows one actor as its provider keeps it: its turn, its state
as its state Schema encodes it, the mode it is in, the calls it waits
on, the invocations it serves, its timers and its outbox. The key is
given as `call` takes it:

```sh
shem inspect desk '"d1"' --url http://localhost:8787
# desk arg:"d1"  turn 4
# state    {"log":["counted"]}
# mode     outer 3 > inner "deep"
# calls    search q1 -> fn/search  r-6a1f...
# serving  count from external  c-90b2...
# timers   2026-12-24T09:00:00.000Z count
# outbox   none
shem inspect counter '{"start":0}' --state
# 4
shem inspect counter '{"start":0}' --json
# {"actor":"counter","key":"arg:{\"start\":0}","turn":3,"readable":true,
#  "state":4,"mode":null,"calls":[],"serving":[],"timers":[],"outbox":[]}
```

| Flag | Meaning |
| --- | --- |
| `--json` | the whole actor as one JSON document (the route's) |
| `--state` | only the state's JSON, for `jq` and diffs (not with `--json`) |

Each part is `none` when empty. `mode` names the mode entered, its
state (none for a mode that is a call), and after `>` the mode active
within it. A call is its slot and key (a mode that is a call: the
mode's name), its target (an actor's id, `fn/<name>`, or `external`),
and its handle; a sleep shows as a timer, not a call. A timer is its
time and the method of a call triggered at that time (else its wire).
A snapshot the running code cannot read (after a deploy that changed
its Schema) is shown all the same, undivided, with an `unread` line
giving the reason (`readable: false` and `reason` in `--json`).

A loop harness (`Harness.loop`) also shows its spend: a `spend` line
for each prompt it is running, the model steps it has taken of its
`maxSteps` and its handle, as `serving` lists it, or
`no prompt running, 16 steps each`. In `--json` it is `spend`, a
`Spend`: `{"unit":"steps","limit":16,"prompts":[{"handle","steps"}]}`.
Other actors have no `spend` key, and neither has a snapshot the
running code cannot read. It counts steps, the one limit a harness
keeps for itself. A `Budget` is shared by every prompt of the process,
so its spend is not any one harness's, and is not shown:

```sh
shem inspect harness '{"instructions":"Review.","workspace":null}'
# ...
# serving  prompt from external  p-41c0...
# spend    3 of 16 steps  p-41c0...
```

Inspecting creates and changes nothing: a key never created (an `arg:`
key never called, an unknown `create:` id) is a 404, exit 2, and stays
one. `fn/<name>` is refused (functions have no instances), and with the
module loaded so is an unknown type (exit 2). In process on memory the
command's own run has no actors (a note points at `serve`); on SQLite,
starting the application resumes its pending work (due timers, kept
calls) before the actor is read, and a note says how much: to see an
actor exactly as it stands, inspect the running server with `--url`.

It reads the route `GET /<actor>/<key>` (see
[HTTP](/docs/guides/http/#inspection-routes)), behind the same
inspection gate as `actors`: 403 or 401, exit 4; 501 or a Shem 405 from
an older deployment, exit 5. Where each provider reads it:

- **Memory** and **SQLite**: the actor's snapshot and its timers.
- **Cluster**: any runner, from the store every runner shares. Its
  timers are those still in the actor's stored outbox; one already
  handed to Cluster's own message storage is not listed.
- **Cloudflare**: the actor's object's storage (snapshot, alarm timers,
  stored sends), which wakes the object.
- **Golem**: the actor's agent, asked by a read-only method only once
  Golem says the agent exists (so a key never created makes no agent);
  each inspect is an invocation, recorded in the agent's oplog.

## What is kept: `shem calls`

`calls` answers "did my trigger run, and when will this `--at` fire":
it lists the calls the provider keeps beyond the request that made
them. Submitted calls (receipts), running or ended; triggered calls not
yet applied; and calls at a time, with when each is due. Timed calls
come first, by due time, then the rest by handle:

```sh
shem calls --url http://localhost:8787
# timed      2026-12-24T10:00:00.000Z fn/remind  ft-e4bb...  timer t-da8a...
# submitted  running   counter arg:{"start":0} hold  c-d42cfb54-...
shem calls --state ended --url http://localhost:8787
# submitted  error     counter arg:{"start":0} fail  c-67b63478-...
shem calls fn/remind --json --url http://localhost:8787
# {"calls":[{"kind":"timed","target":{"fn":"remind"},"handle":"ft-e4bbb578-...",
#  "status":"pending","at":"2026-12-24T10:00:00.000Z",
#  "idempotencyKey":"877b54ed-...","submitted":"2026-12-17T08:17:40.962Z",
#  "timer":{"function":"remind","timer":"t-da8a286d-..."}}],"next":null}
```

A timed call carries its `timer` reference while it can be cancelled, so
one whose reference was lost is still found and dropped:

```sh
shem calls fn/remind --kind timed --json --url http://localhost:8787 \
  | jq -c '.calls[0].timer' | shem timers cancel @- --yes --url http://localhost:8787
```

A coding agent that lost a receipt finds it, and waits for the call:

```sh
shem calls counter --kind submitted --json --url http://localhost:8787 \
  | jq -c '.calls[0].receipt' | shem attach @- --url http://localhost:8787
```

| Argument or flag | Meaning |
| --- | --- |
| (none) | every call the application keeps, but actors' timed calls |
| `<actor>` | calls to actors of that type, but their timed calls |
| `<actor> <key>` | calls to that actor (its timed calls too), and its `open` |
| `fn/<name>` | that function's kept calls (a function has no key) |
| `--state s` | `pending` (default), `ended` (receipts ended) or `all` |
| `--kind k` | `submitted`, `triggered`, `timed`, `open`, `unread`; repeats |
| `--idempotency-key key` | only the calls made with that key |
| `--limit n`, `--after cursor` | a page at a time, as `shem actors` |
| `--json` | the route's document: each call with its receipt, key and times |

Each line is the call's kind, its status (`running`, `pending`, an ended
call's end: `result`, `error`, `interrupted` or `defect`; a timed call's
due time), its target and its handle. `--json` gives each call's
`kind`, `target` (`{"actor","key","method"}` or `{"fn"}`), `handle`,
`status`, `end` (its tag, not its value: `shem attach` reads that),
`at`, `receipt` (as `submit` printed it, ready for `attach`),
`idempotencyKey`, and `submitted` and `ended` times. On Golem, a queued
call whose envelope names a protocol this Shem does not read (an agent
of another Shem version) is listed as `unread`, never left out: its
target is the agent (`{"agent","actor","key"}`), its handle Golem's
idempotency key, and the line ends with its reason, `(protocol 4,
unread)`. A queued call whose body Golem left out for its size is listed
the same way, its handle the oplog index it was queued at and its
reason `body not recorded by Golem (<bytes> bytes)`: Golem records no
key for it, so its start cannot be matched, and it is listed while
Golem still counts that many pending invocations for the agent. A
queued wake-up of Shem's own is no call and is not listed. A triggered or
timed call leaves the listing once it has run; a submitted one stays,
ended, for as long as it can be attached. Listing changes nothing: no
call runs, is applied or is removed because it was listed. An actor's
timed calls are listed one actor at a time, on every provider (they are
kept with the actor, and listing them all would wake every actor): a
wider listing leaves them out and says so on stderr, `shem: note: an
actor's timed calls are listed one actor at a time: give actor and key`
(`actorTimers` with `--json`).

`--state ended` with `--kind timed` or `triggered` is refused (they are
never ended: they leave once applied), as are `fn/<name>` with a key,
`--kind open` without a key, an unknown actor or function (with a
did-you-mean, given the module) and a key that does not decode: exit 2.
In process on memory nothing outlives the command, so the list is empty
and a note points at `serve`; on SQLite, starting the application takes
up its due work first, so a timer already due may run and leave the
list before it is read (a note says how much was taken up).

It reads the route `GET /?calls` (see
[HTTP](/docs/guides/http/#inspection-routes)), behind the same
inspection gate as `actors`: 403 or 401, exit 4; 501 or a Shem 405,
exit 5. Where each provider reads it:

- **Memory** and **SQLite**: their receipts' records (which keep each
  call's idempotency key and its submission and end times), kept
  triggers and timers.
- **Cluster**: any runner. Receipts from Shem's records in the shared
  store; triggered and timed calls read natively from Effect Cluster's
  message storage (its unprocessed messages, each one's submission time
  its id's).
- **Cloudflare**: one actor (`<actor> <key>`) from its object's
  storage, with no API token; anything wider from every object the
  account REST API lists (the API token `shem actors` uses), else 501.
- **Golem**: from the router's component's helper agents, listed by
  one paged `workers/find` listing through Golem's REST API: receipts
  (each one's inbox, `submitted` its creation), function calls at a
  time (from the component's timer agents, each with its reference)
  and, for one actor, its timed calls (from its own timers), whether
  made through the router or by `triggerAt` inside an agent, each
  until it fires or is cancelled;
  triggers waiting in an actor's invocation queue (`triggered`, with
  their idempotency keys and when they were queued as `submitted`),
  from the oplog of each actor agent with invocations queued; for one
  actor, the invocations it serves. 501 without `cleanup`.

## As it happens: `shem events`

`events` answers "what is my application doing right now": it follows
the calls as they are delivered, one JSON line each on stdout, from the
moment it starts until `--limit` lines, `--for` a duration, or Ctrl-C:

```sh
shem events counter --for 30s --url http://localhost:8787
# {"at":"2026-12-17T09:00:00.120Z","actor":"counter","key":"arg:{\"start\":0}",
#  "wire":"invoke","method":"next","handle":"c-8a2e..."}
# {"at":"2026-12-17T09:00:00.124Z","actor":"counter","key":"arg:{\"start\":0}",
#  "wire":"end","handle":"c-8a2e...","end":"result"}
shem events --limit 1 --url http://localhost:8787 | jq -r .actor
```

| Argument or flag | Meaning |
| --- | --- |
| (none) | every actor's events |
| `<actor>`, `<actor> <key>` | one type's, one actor's |
| `--limit n` | stop after `n` lines (exit 0) |
| `--for duration` | stop after `1s`, `5m`, ... (exit 0) |
| `--wrangler <worker>` | read a Worker's log through `wrangler tail` |
| `--golem [-- args...]` | follow one agent's oplog: `golem agent oplog` |

Each line is `at`, `actor`, `key`, `wire` (`init`, `invoke`, `call`,
`element` or `end`), an invoke's `method`, the call's `handle`, and an
end's tag (`end`: `result`, `error`, `interrupted`, `defect`); never a
value. A call's elements and end answered to an outside caller come
under the actor serving it. Nothing delivered before the command started
is printed, and a reader that goes away (`| head -1`) ends it with exit
0.

It reads the route `GET /?events` (see
[HTTP](/docs/guides/http/#following-events)), behind the same
inspection gate as `actors`: 403 or 401, exit 4; 501 or a Shem 405,
exit 5; the server going away mid-stream, exit 3. Where each provider
reads it:

- **Memory** and **SQLite** over `serve`: `ShemProvider.events`. In
  process on memory nothing else delivers, so it exits 5 naming
  `serve`; on SQLite it prints what the store's pending work delivers
  while it runs (work resumed as the application starts may come before
  it listens).
- **Cloudflare**: the Worker answers 501; each object writes each event
  to its log, and `shem events --wrangler <worker>` runs `wrangler tail
  <worker> --format json` and prints those lines (Wrangler may sample
  a busy Worker's log). Under `cloudflare-local` the lines are kept off
  the command's output.
- **Golem**: the router answers 501; each actor's agent's oplog records
  the wires delivered to it, and `shem events <actor> <key> --golem --
  -L` follows it: `golem agent oplog <agent> --format json` (its id as
  Shem names it; the words after `--` passed on, `-L` for a local
  server), then every half second `--from` the entry after the last
  read, printing each `deliver`'s wire and each element or end it hands
  a caller that is no actor, once its invocation is over. No log line is
  written per call. A key Golem has no agent for exits 2.
- **Cluster**: 501, exit 5: no stream of its events yet.

Exit 2: `fn/<name>` (functions have no events of their own), an unknown
actor (with a did-you-mean, given the module), a key that does not
decode, a bad `--limit` or `--for`, `--wrangler` with `--url` or
`--golem`, `--golem` without a key, words after `--` without `--golem`.
Exit 3 also when Wrangler or Golem is missing or fails (their stderr
passes through).

## Turn by turn: `shem history`

`history` answers "how did this actor get here": its turns, oldest
first, each with the wire it applied, the wires it sent, and its state
after, where its provider keeps a log of them. Only Golem does (each
agent's oplog); memory, SQLite, Cluster and Cloudflare keep an actor's
latest snapshot, which `shem inspect` shows, and no history, so there
the command says so and exits 5:

```sh
shem history counter '{"start":0}' --url $GOLEM_URL
# turn 1  2026-12-17T10:00:01.000Z  init {"start":0}
#   state {"n":0}
# turn 2  2026-12-17T10:00:02.000Z  invoke add {"by":2}
#   -> end {"result":2}
#   state {"n":2}
# turn 3  2026-12-17T10:00:03.000Z  invoke next null
#   -> end result
#   state {"n":3}
shem history counter '{"start":0}' --provider sqlite
# {"error":"ShemProvider.persistent keeps no history of an actor's turns,
#  only its latest snapshot","unsupported":"history","instead":"shem inspect"}
# shem: ShemProvider.persistent keeps no history of an actor's turns, only
#  its latest snapshot; see shem inspect                          (exit 5)
```

| Argument or flag | Meaning |
| --- | --- |
| `<actor> <key>` | the actor (its key as for `call`) |
| `--limit n` | at most `n` turns (1 to 1000, default 100) |
| `--after turn` | the turns after this one |
| `--golem [-- args...]` | read the agent's oplog: `golem agent oplog` |
| `--raw` | with `--golem`: Golem's own entries, unmapped |
| `--json` | the page as one document |

With `--json` the page is `{"actor", "key", "turns", "next", "starts"}`:
each turn has its number (from 1, where the log starts), `at` (the log's
time), `input` (`wire`, and an invoke's `method`, `handle` and
`argument`), `sent` (each wire it sent, `to` `external` for a caller
that is no actor) and `state` (after it). `next` is the turn to give
`--after` for the next page (`null` on the last), and `starts` says
where the log starts (`creation`). Without `--json`, a `more:` line on
stderr gives the next page's command.

Where each provider stands:

| Provider | History | In process | `--url`, `serve` |
| --- | --- | --- | --- |
| memory | none (snapshots only) | exit 5 | 501, exit 5 |
| SQLite | none (snapshots only) | exit 5 | 501, exit 5 |
| Cluster | none (inputs kept for an hour) | (not in process) | 501, exit 5 |
| Cloudflare | none (snapshots only) | (not in process) | 501, exit 5 |
| Golem | the agent's oplog | (not in process) | the router reads it |

- **Memory** and **SQLite**: in process the command exits 5 at once
  when `--provider` names them, before anything is built, so a store is
  not opened; otherwise once the module's Layer is built. Over `--url`
  (`serve`, `Http.handler`) the route answers 501.
- **Cluster**: its message storage holds an actor's inputs only until
  Shem's collector deletes them (`RETENTION`, an hour), and none of its
  states: a window that is easy to misread, so it is not shown as a
  history (501).
- **Golem**: the router reads the actor's agent's oplog through Golem's
  REST API with `cleanup`'s credentials (paged; only once Golem's
  metadata says the agent exists, so a key never created is 404 and
  makes no agent; 501 naming `cleanup` on a router without it). From
  outside, `shem history <actor> <key> --golem` reads the same oplog
  through `golem agent oplog <agent> --format json` (its id as Shem
  names it; the words after `--` passed on, `-L` for a local server).
  Either way it maps each wire the agent applied (its `shem-event` log
  line, with the value from the `deliver` that carried it) to a turn, and the snapshot
  the agent takes after each invocation to the state after its last
  turn. An end handed to a caller's inbox shows its value; one only
  logged shows its tag. A wire the agent sent itself, or a timer's,
  shows its kind and handle. A body Golem left out (an entry over its
  size limit, with `-- --omit-payloads`) shows as `{"omitted": <bytes>}`.
  A call whose envelope names a protocol this Shem does not read (an
  agent of another Shem version) is a turn of its own, or a wire sent,
  named `{"unread": "protocol 4, unread"}`: never skipped, and never
  read as this Shem's protocol. `shem events --golem` prints it as an
  event of its own, `"wire": "unread"`. Shem's own wake-ups (a waker's
  `~tick`, a kept end let go, `~receipts`, and the provider's other
  control wires) are no turn, no wire sent and no event, as Shem's
  wake-ups are on Cluster and Cloudflare: a timer a wake-up fires is a
  turn of its own, and a wire sent to arrive later (`~later`) shows as
  the wire it carries.
  The history starts where the oplog starts, at the agent's creation;
  one that starts later says so on stderr. With `--golem`, `--raw` prints
  the oplog's entries as Golem gives them (`--after` an entry's index,
  `--limit` entries), for what the mapping leaves out. The command reads
  only: it never runs a turn, replays or reverts (`golem agent revert`
  stays Golem's).

It reads the route `GET /<actor>/<key>/history` (see
[HTTP](/docs/guides/http/#an-actors-history)), behind the same
inspection gate as `actors`: 403 or 401, exit 4; 501 or a Shem 405,
exit 5; 404 (an actor never created), exit 2. Exit 2 also for
`fn/<name>` (a function call has no actor's log), an unknown actor
(with a did-you-mean, given the module), a key that does not decode,
`--limit` out of range, `--raw` without `--golem` or with `--json`,
`--golem` with `--url`, and words after `--` without `--golem`; an
agent Golem does not have is exit 2 too. Exit 3 when Golem's CLI is
missing or fails (its stderr passes through).

## For a person: `shem console`

`actors`, `inspect` and `events` are made for scripts and agents.
`shem console` shows the same things to a person, on one screen that
stays up to date: the application's actors, one actor's state, and the
live tail of calls. It runs in the terminal, or in a browser with `--web`:

```sh
shem dev &                                    # prints http://127.0.0.1:8787
shem console --url http://127.0.0.1:8787      # the terminal console (on Bun)
shem console --web --url http://127.0.0.1:8787
# shem console: http://127.0.0.1:53114/?secret=3q9...  (open it once)
```

| Key | Does |
| --- | --- |
| `j`, `k`, arrows | move the cursor |
| `g`, `G` | the first row, the last |
| Enter | open the actor under the cursor |
| `1`, `2` | the actor's State tab, its Events tab |
| `R` | read again: the list, or the actor's state |
| `p` | pause the tail (what arrives is held and counted); again to resume |
| `n` | show the actors that arrived since the list loaded |
| `:` | the palette: `actors`, `actors <type>`, `events` |
| Esc | back, with the cursor where it was |
| `q` | quit (terminal) |

The list holds its cursor on an actor while new ones arrive (they wait
behind "N new · show"). Moving the cursor in the tail pauses it, so the
row under it stays put. The State tab shows the state raw, as its Schema
encodes it, and reads it again after each turn the actor ends.

The web console's address is a deep link: copy it, and it opens the
same view. `/actors/<type>/<key>?tab=events&connection=local` is that
actor on its Events tab. `/events` is the tail and `/` the list. Each
part is URI-encoded, so any key works. A link opens on the connection
it names, whose name starts the breadcrumb: `local` on loopback, else
the URL's host. A link that names a connection the console is not
connected to opens the list, with a note saying so. It never shows
another connection's actor in its place:

```text
http://127.0.0.1:53114/actors/cart/create%3A6f1d...?tab=events&connection=local
```

Every screen sits in one frame. The top bar holds the connection (with
a production band, and a lock when its writes are off), the breadcrumb,
whose parts are links, the live indicator and the user menu. The live
indicator says `● live`, `○ paused` or `◐ stale` (Shem stopped
answering), or `◌ connecting` before Shem first answers, and when the
console last heard from Shem.

The connection's chip says `● connected`, or `◌ reconnecting` while an
events stream that ended is asked again. An events stream stays open
however long your application is quiet. When it ends anyway (Shem
restarted, the socket failed, a proxy cut it), or is answered with a
5xx such as a proxy's 502 or a server's 503, the console asks again
after 1, 2, 4, 8 and 16 seconds. A 501 means the stream is not served
there, and is not asked again. Once it is heard again, the chip reads
`● connected · not shown 10:02:01–10:02:09 UTC`: Shem's events stream
keeps no history, so the wires it delivered between the loss and the
reconnect are not shown in the live views. Reload a list to read what
changed. After the last try the chip reads `✗ lost`, with why that try
failed. The chip follows the stream itself: while the stream is being
asked again or is lost, other reads that answer don't change it. It
reads `● connected` again only once the stream is heard. When a try got
no answer at all and another read answers, Shem is back, so the
console asks the stream again at once instead of waiting out the rest
of that wait. A refresh (R) asks a waiting stream again at once. A
lost stream stays lost until you refresh: each refresh asks it once
more, and once it's heard the chip names the gap.

The sidebar lists
Actors and each type with its count, and Events. Checks and Jobs are
listed as not served until Shem has them. The status bar names the
connection and what it serves, when the view last updated, and the
keys. The user menu names the identity the connection's token carries:
a JWT's `sub`, any other token by its fingerprint (`token 0a1b2c3d`,
never the token itself), else your OS user. Shem keeps no identity of
its own. Past 10 000 actors a count shows `—`, never a guess.

| Key | Does (web) |
| --- | --- |
| `:` then `actors <type>` | one type's list, also at `/actors/<type>` |
| `o` | the open actor full width; again to split |
| arrows on the separator | widen or narrow the actor beside the list |
| `a` | the agent panel (not served yet) |
| Ctrl-`\` | hide or show the sidebar |
| `p` | pause the list's arrivals (the tail keeps its own `p`) |

Overview (`/overview`, `:overview`, or the sidebar's first entry) is
the connection at a glance. Each card reads its own source and fails
alone. **By type** gives each type's count, as `shem actors` does; a
row opens that type's list. Past 10 000 actors, or on a provider that
refuses the listing (Golem answers 501 with what to use `instead`), the
card says so and shows no count. **Recent defects** lists the last ten
calls the events stream ended `defect` or `interrupted` (a crash ends
its call interrupted) since Overview opened, since Shem keeps no
journal; Enter opens the actor. **Status**, **Checks** and **Version**
say they are not served yet. On a connection on loopback, where
`shem serve` and `shem dev` run, **Restart** asks first, then does what
`shem restart --url <url>` does.

Deploys (`/deploys`, `:deploys`, or the sidebar's entry) lists the
versions the actors ran on, newest first, with when and by whom each
was deployed, its commit, what it changed, the actors last on it and
the defects since. `j` and `k` move and Enter opens a version's detail
(`/deploys/<version>`). What it shows follows `shem deployments`:

| Connection | Deploys says |
| --- | --- |
| SQLite, memory, Cluster | no deployments: they keep no code versions |
| A local Worker (Miniflare, on loopback) | no deployments |
| A deployed Worker | not served: `shem deployments cloudflare` |
| Golem, local or deployed | not served: `shem deployments golem` |

Shem lists deployments only from the command line for now, so Deploys
says "not served yet" and names the command instead of listing them
(on a local Golem server, `shem deployments golem -L`). The changed handlers, the
actors a version cannot read and the defects since say `unknown` until
Shem reports them. Beside the list is the provider's rollback note, in
its own words. Deploys offers no rollback yet, and none of its keys
writes. The terminal console points you to the web console for
Deploys.

Opening a view adds a browser history entry. Esc, the browser's back
and forward, and a dialog over a view replace it, so back returns to
the view you left, with its cursor where it was. At 1 120 px or wider
an actor opens beside the list; narrower, it takes the list's place, and
Esc brings the list back with its cursor. Below 1 200 px wide the
breadcrumb and search fold behind `⋯`, and the agent panel opens over
the content. A long connection status, such as a lost stream's error,
is cut with `…` after its `✗ lost`. Hover the chip to read all of it.

### Connect: your connections, and what each serves

`:connect` (or the switcher's Connections link, or `/connect`) opens
Connect in the web console. It lists the connection you started on,
the modules it hosts, and your saved connections and the project's
(`.shem/console.json`), yours first, each name once. A connection no
file holds is listed under "Found, not saved", and the ones a file
holds under "Saved connections". `j` and `k` move through both lists;
Enter shows what a connection serves, and Enter again opens it in this
tab; `n` adds one; `R` asks again.

```json
{
  "connections": [
    { "name": "staging", "url": "https://staging.shop.example",
      "types": ["order"], "tokenEnv": "SHOP_STAGING_TOKEN" }
  ],
  "notes": [
    { "target": { "type": "order" }, "text": "over $500 waits for review" }
  ]
}
```

A connection names its token's environment variable, never the token,
and a file that holds a token is refused. Adding one from Connect asks
it first (Test), then saves it in your file; a module served in memory
is held for this run only. Writes stay off until you turn them on.

What a connection serves is its capability map: the list, one actor,
its history, the method list, calls, events and writes, each on, off
(in Shem's own words, with what to use instead), or not a route in
this Shem, which
Connect names before you open an older Shem. Each screen decides what
to show from the map, never from the provider's name. Until Shem lists
what it serves, Connect asks each route once and marks the map
"probed". A token whose writes are refused shows as a reader's. A
read-only connection (`--read-only`, or saved with writes off) sends
nothing but GETs: its writes are not asked, and show as off
(read-only). On Golem, where an inspect applies an agent's queued
update first, the map inspects no actor, so its inspect and history
are not asked. A connection that cannot connect says why, and which
request met it.

The project file's `notes` pin a note on an actor type, or one actor
(`"key"`): it shows in that actor's header. The console never writes
the project file; a team pins a note by committing it.

### The actor detail: its header, its trouble, and Golem

An actor's detail starts with a header: its status, its id (with a
copy button), its turn, mode and version, and its actions. Below the
header are its tabs: State, History, Modes, Invocations, Timers,
Outbox, Graph and Agent. In a narrow pane they wrap onto a second
row, so every tab stays in view.

| Key | Does (web detail) |
| --- | --- |
| `1` to `8` | the tabs, State to Agent, in that order |
| `9` | Events, the actor's live tail |
| `R` | read the actor again |
| `y` | copy its `shem inspect` command |
| Esc | back to the list it came from |

If the actor is in trouble, a band names it, and a link that names no
tab opens at the trouble. An unreadable snapshot opens State. A timer
more than a minute late opens Timers, with that timer focused:

```text
http://127.0.0.1:53114/actors/order/arg%3A%7B%22id%22%3A%22o-48213%22%7D?connection=local
```

Add `&tab=state` to the link to open State whatever the trouble. Shem
doesn't serve an actor's status yet. Until it does, the header's status
(idle, active or unreadable) and version come from `inspect`, marked
"as inspected".

On Golem, inspecting an agent applies any queued update first. So the
console asks before it opens an agent: Enter opens it, Esc goes back.
It sends nothing to the agent until you choose.

The terminal console draws the same detail, with the same keys: `1` to
`8` for the tabs and `9` for Events. Its header puts the status and the
title on one line, and the turn, mode and version on the next, with the
write keys on the right. Where the detail has fewer than 120 columns,
the receipts and the provider fold behind `⋯ 2` and the keys behind
More; the key row at the top still names them. The terminal draws
State, History and Events now. Each other tab names the ticket that
brings the terminal's version, and the web console draws it today.

```text
· idle · as inspected   order o-48213
turn 41   awaiting-payment   not served (as inspected)   ⋯ 2   More
[1 State] 2  3  4  5  6  7  8  9
```

The strip never cuts a word. When the labels don't fit, as at 80
columns, the tab shown keeps its whole name and the others show their
digits. Press a digit to open its tab.

### The Invocations tab: sequence and waterfall

The web detail's Invocations tab (`4`) shows what the actor serves
now, its ended receipts (newest first) and the calls it holds. It
reads the same listing as `shem calls`:

```sh
shem calls order 'arg:{"id":"o-48213"}' --state all --json
```

Pick an invocation to see its sequence: the call from its caller, the
calls the actor holds while it runs, and its end back to the caller.
Press `v` for its times. Steps within a minute are drawn as a
waterfall, each bar offset by its start. Steps further apart are drawn
as Durations, each bar from zero beside its start time. Opening an
invocation scrolls its steps into view and focuses the first.

The cards stack, and each table fits the width it has. A long handle
wraps rather than being cut. A column that can't fit is left out, and a
note above the table names it.

On this tab `x` belongs to the tab, so the header's Cancel shows no key
here: click it instead.

| Key | Does (Invocations) |
| --- | --- |
| `j`, `k` | move over the invocations, or the steps of the one shown |
| Enter | show its sequence; on a step, open the receiving actor's History |
| `v` | the sequence, or its times |
| `h` | back from the steps to the invocations |
| `x` | interrupt the invocation shown (disabled for now, with the reason) |

Some of the tab waits on Shem, and the tab says so:

- Shem can't yet interrupt an invocation from outside, so `x` and each
  running row's Interrupt are disabled, with the reason.
- The times come from the receipt, from submitted to ended, until Shem
  reports each step's own time.
- A step opens History, not the turn that took it, until Shem keeps a
  journal of turns.

### The Modes, Timers, Outbox, Graph and Agent tabs

The web detail's other tabs show what `shem inspect` holds for the
actor:

```sh
shem inspect order 'arg:{"id":"o-48213"}' --json
shem calls order 'arg:{"id":"o-48213"}' --kind timed --json
```

- **Modes** (`3`) shows the mode the actor is in, and any mode within
  it. Press `v` to read it as a list.
- **Timers** (`5`) lists its timers by due time: the time of day for
  one due today, else the date and minute. Hover a due time for the
  full timestamp. A call triggered at a time has a Cancel, disabled
  for now with the reason; `shem timers cancel` cancels it. A
  `Timer.Sleep` reads "can't cancel".
- **Outbox** (`6`) lists the sends not yet delivered.
- **Graph** (`7`) lists its neighbours: the calls it holds, the callers
  it serves and where its outbox sends. Enter opens an actor. Beside
  them is what its type may reach, as the implementation declares it
  (`GET /<actor>?permissions`). That's the functions it calls, the
  types it calls, the types it creates, and the Shem services it uses.
  A kind with no names says it declares none. Reading it wakes no
  actor.
- **Agent** (`8`) shows a harness actor's transcript. Enter expands a
  tool call. A loop harness's budget shows a bar for each running
  prompt, named by its handle: its steps out of the limit, as the
  `spend` line of `shem inspect` has them (`3 of 16 steps`). An idle
  one says `no prompt running, 16 steps each`. An actor that is not a
  loop harness says `no step budget`. `x` opens the Interrupt dialog,
  which names each running prompt, its spend and the tool calls
  running.

| Key | Does |
| --- | --- |
| `j`, `k` | move over the rows (Timers, Outbox, Graph, Agent) |
| `v` | Modes: the chart, or the path as a list |
| Enter | Graph: open the neighbour; Agent: expand the tool call |
| `x` | Timers: cancel (disabled for now); Agent: interrupt the prompts |

Some of these wait on Shem, and the tabs say so:

- Modes shows only the mode the actor is in until Shem serves a type's
  modes and transitions, and its path waits on a journal of turns.
- Graph's static part needs a router that hosts the type. Another
  server's router says so in Shem's words, with what to ask instead.
- On Cluster, `shem inspect` lists no timers yet, so Timers says so.

### Events, the live tail

Events (`/events`, or `:events` in the palette) shows every call as it
is delivered, newest first. It has a row for each wire: init, invoke,
call, element and end. It keeps the newest 1 000 wires and counts what
arrived in the last minute:

```text
● live · 32 wires/s
showing 1 000 of 1 920 in the last minute (cap)
```

| Key | Does (Events) |
| --- | --- |
| `p` | pause, and resume: what arrives while paused is held and counted |
| `j`, `k`, `g`, `G` | move (which pauses), first, last |
| Enter | open the actor of the row under the cursor |
| `/` | the filter field; Enter gives the keys back |

The filter takes the query language over a wire's own fields: `type`,
`key`, `wire`, `method`, `handle` and `end`. It applies at once to the
wires kept, and to each one that arrives:

```text
wire:end end:error,defect
```

Some providers serve no events stream: `GET /?events` answers 501 there.
On Golem and on Cloudflare, Events says so and names what to use
instead. It reads nothing more, because on Golem an inspect wakes the
agent, and on Cloudflare a listing wakes every object. On Cluster (or an
older Shem, which answers 404), it lists the first 60 actors instead and
polls their `inspect`, at most 60 reads a minute. Each change of turn a
poll sees becomes a row, `turn 3 → 5`.

In a narrow window the table stays inside its card. Each column is as
wide as its header or its widest cell, whichever is wider, so a header
is never cut. A long method or handle is cut with … (hover for the
full text), and the actor takes the rest. Where the columns
still do not fit, the handle goes first, then the method, then the end,
and a note names them: `1 column hidden at this width: handle`. TIME,
ACTOR and WIRE always stay. While Events streams, or the Actors list
is open, an actor created anywhere updates the sidebar's count for its
type within 2 seconds.
Where listing actors is costly (on Cloudflare every listing wakes every
object, and Golem's listing stops at 10 000 agents), the sidebar
instead says how old its counts are: `counted 40 s ago`.

### The Actors list, saved views and the cost notice

The web console's list reads a page of 1 000 actors a type, newest
activity first, and holds 10 000 at most. Its rows fill the window down
to the status bar; scroll for the rest, and the cursor's row stays in
view as you move. A header's button sorts by its column, and the column
field adds a `state.<path>` column:

| Key | Does (web list) |
| --- | --- |
| `/` | the query field (`type:cart turn>3`); Enter applies it |
| Space | mark the row under the cursor |
| `x`, `*` | clear the marks, mark every row loaded |
| `d` | compare the two marked rows (one type), path by path |
| `c` | New actor, when no row is focused |
| `r`, `b`, `e`, `f`, `H` | retry, rewind, edit, fork, hold the row |

The write dialogs are not in the console yet: those keys name the write
and send nothing. With rows marked, "All N matching" reads "load all to
act" until Shem filters a listing, and status, version and open
receipts read "not served" until Shem serves them. Beside an open
actor, the list keeps the mark, type, key, turn and state columns, and
the column it is sorted by.

Each type is read on its own, so a type the server can't list hides
no other type's actors. If the connection names a type the application
lacks, the list shows the other types' rows and names the missing one
in Shem's words: `support is not served here: no actor "support"`. Its
sidebar count reads "—", marked "not served". The total reads "—"
too, since it would leave that type out. The list fails as a whole
only when no type can be read.

In a narrow window the list never scrolls sideways. Each column is as
wide as its header (with its sort arrow, and a state column's remove
button) or its cells, whichever is wider, so no header is cut. It
drops columns until the rest fit: open receipts, version, mode, last activity and
turn first, then the state columns you added, the last one first.
Status, type, key and the column the list is sorted by always stay,
and a note by the count names what went, such as "3 columns hidden at
this width: mode, version, open". The type column is as wide as its
longest type name, up to 24 characters, beside the actor too, and the
key takes the room left.

A view is the list's query, columns and sort, and its link says all
three. "Save view" names it, and the sidebar lists the views saved on
the connection, each opening its list. "Copy link" copies the address:

```text
http://127.0.0.1:53114/?q=type%3Acart&cols=state.owner&sort=key&connection=local
```

The console's server keeps the views in `console-views.json` beside
the saved connections (`~/.config/shem`), or the file
`$SHEM_CONSOLE_VIEWS` names, readable by you alone.

Before a scan that wakes many actors, the console says what it costs.
On Cloudflare every listing request wakes each Durable Object of the
namespace, so the list asks first ("List them" or "Not now", with the
count of requests and wake-ups), then reads again only when you press
`R`. The sidebar's counts don't refresh on their own there. On Golem a
listing wakes no agent, but stops at 10 000 agents, and the list never
inspects a row, since that wakes the agent. Memory, SQLite and Cluster
wake nothing, so nothing asks. Until Shem reports its provider, name
it on the connection: `"provider": "cloudflare"` in a
`$SHEM_CONSOLE_CONNECTIONS` entry.

The console reads the inspection routes only (`GET /<actor>`,
`GET /<actor>/<key>`, `GET /?events`; see
[HTTP](/docs/guides/http/#following-events)), so it needs a running
application (`--url`, a target's url, or `$SHEM_URL`) and its module,
for the actor types. The headers you give (`-H`, a target's) never go
on a command line: the terminal console gets them on a pipe, and the web
console's process in its environment. With `--web` they stay in the
console's local server, which:

- listens on 127.0.0.1 only, and checks every request's `Host` and
  `Origin`;
- prints its URL once, with a secret for this session; the first load
  trades the secret for an `HttpOnly` cookie and drops it from the
  address bar, and any request without that cookie gets 401;
- adds the token to what it forwards to Shem, so no page, address or
  answer the browser sees carries it.

`--port n` picks the web console's port (default: a free one), and
`--json` prints `{"url", "origin", "port"}` instead of the line. The
console is its own package, `shem-console` (Effect UI); `shem console`
finds it beside your project (`$SHEM_CONSOLE` names its folder; set
to a folder with no package in it, the command fails and names that
folder, with no other place tried). The
terminal console runs on Bun 1.3.14 or later, since OpenTUI needs FFI;
without Bun, use `--web`. It draws by palette index, so your terminal's
theme applies. It reads `$COLORTERM` and `$TERM` for 256 colours or 16,
`$SHEM_CONSOLE_COLORS=256|16|none` overrides them, and `$NO_COLOR` turns
colour off. Without 256 colours the cursor is reverse video, and every
status keeps its glyph and word. Plain text is your terminal's own
foreground in every mode. Exit 2: no `--url` or module for `--web`,
`--port` without `--web`, `--token-env` naming an unset variable, an
unknown saved connection, a malformed `$SHEM_CONSOLE_CONNECTIONS` or
`$SHEM_CONSOLE_HOSTED`, half of the model's pair, or `shem-console` not
installed; exit 1 when Bun does not start.

### The terminal console: connections, links, a token

Give the token by the name of the variable that holds it, never the
token itself, and the terminal console sends it as a bearer token:

```sh
export SHEM_TOKEN=...                                   # however you keep it
shem console --url https://shop.example --token-env SHEM_TOKEN --name prod
shem console                                            # the one used last
shem console --connection prod                          # a saved one, by name
shem console '/actors/order/o-48213?tab=events&connection=prod'
shem console --url http://127.0.0.1:8787 --read-only    # every write off
```

- `shem console` hands the token to the console's process on a pipe and
  takes `$SHEM_TOKEN` out of its environment, so neither its command
  line nor its environment holds the token (`ps` shows neither).
- Each connection you open is saved in `~/.config/shem/console.json`
  (or `$XDG_CONFIG_HOME/shem/console.json`), readable by you alone
  (mode 600), with its name, URL, actor types, flags and the name of
  its token's variable. The token is never written. A project can keep
  shared ones in `.shem/console.json`, which the console only reads.
- With no `--url`, `shem console` opens the connection you used last.
  `--connection <name>` opens a saved one, and a link's `connection=`
  opens the saved one of that name. With nothing to open, the console
  says how to connect and where connections are saved.
- A link is the same route the web console's address names, so a link
  copied from either opens the same view in both.
- `--read-only` turns every write off on that connection: the header
  says "writes off" and no write is sent. `--production` marks it
  production, and `--no-color` is `$NO_COLOR`.
- When a reload fails, the list keeps its rows, stale, under the
  failure, and the header says the connection is lost; `R` reads again.
- `q`, Ctrl-C and a crash all leave your terminal as it was: the
  alternate screen left, the cursor shown, raw mode off. A crash also
  prints one line saying what failed, and exits 1.

### The terminal's colours and its component gallery

The terminal console colours text by role, and each role is a palette
index, so your terminal's theme decides the actual colours:

| Role | Used for | 256 colours | 16 colours | No colour |
| --- | --- | --- | --- | --- |
| plain | text | your foreground | your foreground | your foreground |
| focus | the cursor | 173 (clay), bold | reverse video | reverse video |
| live | live, the tab shown | 173 (clay) | your foreground | your foreground |
| ok | `✓ ok`, connected | 2 | 2 | your foreground |
| defect | `✘ defect`, `✘ error`, lost | 1 | 1 | your foreground |
| caution | `◆`, held, stale, writes off | 3 | 3 | your foreground |
| dim | idle, labels, hints | 8 | 8 | your foreground |

Every status keeps its glyph and word, so nothing depends on colour, and
a marked row is underlined and carries `•`.

`SHEM_CONSOLE_GALLERY=1 shem console` opens the component gallery in
place of the console, on the connection you give. It is a developer's
view of every component, drawn with that connection's live rows:

- the status chips and the four states: loading, error, unsupported and
  empty;
- key caps, the breadcrumb, tabs, a copy-as-command block, a sparkline,
  a toast and a job row;
- the table, where `j`/`k` and `g`/`G` move and `Space` marks a row, and
  the tree, where `l` opens a node and `h` closes it;
- a dialog with its typed confirmation: type the key's last five
  characters.

`]` and `[` change the page, `Tab` moves the keys between the table and
the tree, `R` reads the rows again, and `q` quits. The gallery writes
nothing.

### The terminal's frame

The terminal console draws one frame around every view:

- **Header, first row:** the connection's name and URL, `writes off`
  when its writes are off, the live word (`● live`, `○ paused`,
  `◐ stale`, or `◌ connecting` before Shem first answers), a job's
  progress when a job service answers, and the
  connection's state.
- **Header, second row:** the focused view's five most useful keys,
  then `: view`, `a agent` and `q quit`. On a narrow terminal the view's
  keys drop first.
- **Breadcrumb:** where you are, for example `local › cart › <key>`.
- **Body:** one view at a time, as a stack. `Enter` opens what the
  cursor is on, `Esc` goes back, and `-` returns to the view you saw
  before (press it again to come back).
- **Command line:** the bottom row, for `:` and for messages.

At 140 columns or more, an actor you open stands beside the list. `o`
gives it the full width, and `o` again splits it. `a` opens the agent's
pane: the right third at 140 columns or more, the bottom third below.
`Tab` moves the keys to the next panel (the list, the detail, the
agent's pane) while no field has them. The panel with the keys has a
clay border.

The header shows the provider and the code version once Shem serves
them (tickets 253 and 258). It shows the failing checks once the checks
engine lands (ticket 277), and the defect count once actors carry a
status (ticket 250).

The command line's right side shows what the web console's status bar
shows, from the same model: the connection, what it serves, and the
last update, for example
`local · events on · journal not served · writes on · updated just now`.
`events …` means a stream was asked for and hasn't answered yet. On a
screen that opens no events stream, such as Connect, the line leaves
events out: `local · journal not served · writes on`.
A message, when there is one, takes the left.

The key hints follow the same rule: a hint is shown only when its key
can do something on the screen as it is.

| On | The key hints leave out |
| --- | --- |
| A list with no rows | moving, opening, marking and comparing |
| A list with one row | moving and jumping to the first or last |
| The Actors list, with no new actors waiting | `n show new` |
| An empty Deploys | all but `R refresh` and `esc back` |
| A version's detail on Deploys | all but `esc back` |
| Connect and Deploys in the terminal | all but `esc back` |
| Invocations, with nothing served or kept | moving, opening, `v` and `x` |
| Invocations, nothing running shown | `x`, which otherwise shows disabled |

### Keys, focus and Esc in the terminal

The terminal console and the web console share one key table. A key
that only one of them has is marked in the table: `q` (quit) and `Tab`
(next panel) are the terminal's, and `F6` (the latest toast) is the
web's.

No key writes on its own. A write key opens its dialog, and the
dialog's button, or on production its typed confirmation, is the second
step:

| Key | Opens |
| --- | --- |
| `c` | invoke a method; on a list with no row, New actor |
| `r` | retry |
| `b` | rewind |
| `e` | edit state |
| `f` | fork |
| `x` | cancel or interrupt |
| `H` | hold or resume |
| `u` | undo |

When a write key cannot open its dialog, the command line says why and
nothing is sent. Either writes are off for the connection
(`shem console --read-only`), or Shem serves no such write yet. For
example, with writes off:

```text
 writes are off for local: retry opens nothing
```

On a list, the write keys act on the marked rows, or else on the
focused row. With no row, `c` opens New actor. A write key on an empty
list says so on the list's top line. The other dialogs arrive with their
own tickets.

### Invoke

`c` on an existing actor opens Invoke: on the actor's screen, on a
list's focused row, or on marked rows of one type. Invoke asks Shem for
the type's methods (`GET /<actor>?methods`) and then:

1. You pick the method. The list is in the definition's order. A type
   with one method goes straight to its form.
2. You fill the method's argument. The form is built from the
   argument's JSON Schema, with one field per value: text, a number, a
   choice, true or false, an optional field you turn on, a list with
   its length, or one of several shapes. Review checks the value against
   the schema before anything is sent, and says why it is refused.
3. You confirm in the dialog frame, as for every write. The frame names
   each actor, says the call runs even if the actor changed since the
   view, and shows the `shem call` command (`y` copies it, one line per
   actor). On production you type the key first.
4. The answer is checked against the method's schemas: a result against
   its result schema, and a typed error (Shem's 422) against its error
   schema. Each answer line names its actor's key only when several
   actors were called.

```text
Call add on counter create:7f3a…
  This runs even if counter create:7f3a… has changed since this view (4 s old)
  $ shem call counter create:7f3a… add '{"by":5}' --url http://127.0.0.1:8787
  ✓ ok · 12
  matches the method's result schema
```

In the terminal, `↑` and `↓` move, `Enter` picks a method or edits a
typed field, `Space` steps a choice, `e` goes back to the form, and
`Esc` closes Invoke. On the web each row is a field, and Review and Run
are buttons.

A Shem that does not serve the method list answers that request with its
listing, a 404 or a 501. Then `c` opens nothing, and the command line
says Shem serves no list of the methods yet; `shem call` still does the
call. The console decides this from Shem's answer, never from the
provider's name. Connect's capability map shows the same answer as
Methods.

In the web console every write's dialog is drawn in one frame, so the
confirmation, a refusal and a stale view look the same in each:

- What the write acts on, the command that does the same write (`y`
  copies it), and the MCP call, marked not served yet.
- The guard the write would send: the turn it expects. Shem serves no
  such guard yet, so the frame says so in plain words, with the view's
  age:

  ```text
  This runs even if counter create:… has changed since this view (12 s old)
  ```

- `⚠ as of 31 s ago` once the view is older than 30 seconds. `R` reads
  again and keeps what you typed.
- Reason, or Reason (audit) where the method's argument has a `reason`,
  which the field fills. Elsewhere Shem records no reason, and the field
  says so.
- The confirmation: the button on a local connection; on production the
  key's last five characters typed (a new actor's type), and the run
  button stays off until they match.
- The answer, sent once and never again: done; a refusal in gold with
  Open turn N and Preview again; or, where the provider does not serve
  the write (a 501), its words and what to use instead, and the write
  stays off on that connection.

The dialog is modal: `Tab` stays inside it, `Esc` closes it and `Enter`
runs it.

While a dialog is open it has the focus, and every key outside it does
nothing until it closes. `Esc` undoes one thing per press, in this
order:

1. the palette's field;
2. a dialog;
3. a menu;
4. the message on the command line;
5. the agent's pane;
6. the view.

A field with the focus takes every printable key: typing `c` into the
palette never opens a dialog. Only `Esc`, `Enter` and `Ctrl-K` (the
palette, like `:`) act while a field has the focus.

Settings can remap a single key or turn it off. A remapped key acts at
once, and its old key does nothing.

### The Actors list in the terminal

The terminal draws the same list as the web console, at 80×24 and
wider. Its first line is the query bar, with the count on the right:

```text
/ type:order                                          30 match
  filtered here, over all 87 loaded: the provider does not filter yet
30 actors        sorted by last activity, newest or largest first
  STATUS    TYPE      KEY                       LAST ACTIVITY ↓
▌ —         order     arg:{"id":"o-48433"}      just now
▌▸—         order     arg:{"id":"o-48426"}      just now
  —         order     arg:{"id":"o-48419"}      just now
  2 marked   r retry   x cancel   b rewind   H hold   e patch   f fork
```

| Key | Does |
| --- | --- |
| `/` | focus the query bar |
| `Tab` | complete the token (up to six choices, `↑` `↓` to pick) |
| `Enter` | run the query; on a row, open the actor |
| `Esc` | leave the query bar |
| Space | mark the row (`▌` in the gutter) |
| `*` | all matching: "load all to act" until Shem filters a listing |
| `d` | compare the two marked rows (one type) |
| `n` | show the rows that arrived while you were away from the top |

A malformed query keeps the rows of the last one that ran. Its error
line puts a caret under the token at fault:

```text
/ type:order turn>>4            showing the query before the error
                  ^ column 17: turn compares numbers: >4 is not one
```

When the terminal is narrow, columns drop in the same order as on the
web. Status, type, key and the sort column always stay, and a note
names the columns that went.

`d` opens the two actors' states side by side, with each path that
differs marked `≠`. `Enter` on a differing path adds it to the list as
a `state.<path>` column and goes back to the list. On two rows of
different types, `d` says it compares one type only.

On Cloudflare, every listing wakes each Durable Object, so the list
asks first: `Enter` lists them, and `n` is not now. The notice says how
many requests the listing makes. On Golem past 10 000 agents, the list
shows Golem's own refusal and its `instead: golem agent list`.

The palette saves and opens views:

```text
:save orders     saved the view orders: shem console '/?q=type%3Aorder&connection=local'
:views           orders
:orders          opens the view (or :view orders)
```

The views are kept in the same `console-views.json` as the web
console's, so a view saved in one opens in the other.

### Overview in the terminal

`:overview` opens Overview in the terminal too. It has the same cards
as the web's, drawn as one view that scrolls, at 80×24 and wider:

```text
 5 actors on local

 ─ By type ───────────────────────────────────────────────────
▸ counter   3
  cart      2

 ─ Status ────────────────────────────────────────────────────
  Status is not served here yet: Shem reports no actor status,
  so these are today's counts only.
```

`j` and `k` move between the rows you can act on, in this order:

| Row | `Enter` | Write keys |
| --- | --- | --- |
| a type | opens that type's list | say why nothing opens |
| a recent defect | opens the actor | act on that actor, as on a list's row |
| Restart | asks, then restarts on a second `Enter` | say why nothing opens |

When the view is taller than the panel, its last row says
`↓ more below`. A card's heading is never left at the foot without
its content: it moves below the cue. On the last row you can act on,
the view scrolls to its end, so Version and Restart are reached.

Moving off Restart cancels its question. `R` reads the counts again,
and `Esc` goes back. Each card says on its own when it is loading,
empty, failed or not served by the provider, such as Golem past
10 000 agents. When a checks engine serves check cards, each card's
query line becomes a row too.

### Untrusted text in the terminal

Actor data, keys, server error bodies and connection names are data,
and the terminal console never draws them raw. Each one goes through a
single escape first:

- a control character or escape sequence is drawn as its escaped form,
  for example `\x1b[2J` or `\x07`;
- C1 controls (such as `\u009b`, CSI), bidi overrides and isolates
  (`\u202e`, `\u2066`), and zero-width and other format characters are
  drawn as `\uNNNN`;
- a tab becomes two spaces, and a newline inside a value becomes `\n`.

The width of a value is measured on its escaped form, wide characters
included, and a long value is cut to its field with `…`. So a value
cannot move the cursor, clear or shift the frame, set the window title
or colours, write your clipboard (OSC 52) or hide a link's target
(OSC 8). Only the console sets the title and colours.

On an actor, `y` copies the `shem inspect` command for it, escaped. It
copies nothing else, and never a raw byte of the data.

For example, an order whose id holds `ESC ] 0 ; pwned BEL` shows that id
as `\u001b]0;pwned\u0007` (the key is JSON), and the window title does
not change.

The terminal runs no app renderer yet. State is drawn as JSON. App
renderers (C13) arrive with ticket 193. They will run as trusted
application code, and one that fails will fall back to the default view.

### More connections, hosted modules, the model

The web console's server can hold more than the one connection you
name, and each browser tab is a session of its own, on the connection
its address names (`?connection=<name>`). Give the others, each with
its own headers, in `$SHEM_CONSOLE_CONNECTIONS`. Give modules to run in
memory beside them in `$SHEM_CONSOLE_HOSTED`, and a model in
`$SHEM_CONSOLE_MODEL_URL` and `$SHEM_CONSOLE_MODEL_KEY`:

```sh
export SHEM_CONSOLE_CONNECTIONS='[{"name": "prod", "url": "https://shop.example.com",
  "types": ["order"], "production": true, "headers": {"authorization": "Bearer ..."}}]'
export SHEM_CONSOLE_HOSTED='[{"name": "scratch", "app": "./src/app.ts"},
  {"name": "v13", "app": "./old/app.ts", "role": "preview"},
  {"name": "whatif", "app": "./src/app.ts", "role": "whatif"}]'
shem console --web --url http://127.0.0.1:8787
# open .../?connection=prod in one window and .../?connection=local in another
```

- A tab reaches its connection as `/connections/<name>/shem/<route>`,
  with that connection's headers added by the server: two tabs on two
  connections never share one, and the browser holds neither token.
- A hosted module runs as `shem serve --memory`, a child of the server
  that stops with it. Role `connection` (the default) is listed as a
  connection; `preview` is an older module beside the current one, for
  a rollback preview; `whatif` is a private copy, never listed:
  `POST /console/whatif` with `{"type", "argument", "method", "input"}`
  makes a fresh actor there, calls the method once, and answers
  `{"key", "status", "answer", "turn", "state"}`. A hosted module gets
  the server's environment less every secret, so the application's code
  holds no token and no model key.
- Live views are server-sent events, `/connections/<name>/events`
  (`?actor=` and `&key=` to scope them), one upstream per connection
  and scope, shared by the tabs. Each event has an id. A tab that drops
  comes back with `Last-Event-ID` and gets what it missed, none twice.
  One that missed more than the last 1 000 kept gets a `gap` event
  first. A slow tab is written only as its socket drains, so it costs
  the server one socket's buffer, however far behind it falls.
- `POST /console/model` is forwarded to the model with its key added.
  Every secret the server holds is redacted from what the model is sent
  and from what it answers.
- The server forwards `GET` and a `POST` of JSON (a write), and refuses
  any other method (405), a `POST` that is not JSON (415) and a body
  over 1 MiB (413). The page itself is still read-only.
- The job routes, `/console/jobs`, answer 501 "not served" until the
  job service exists.
- The server exits when the `shem console` that started it is gone,
  even killed.

### The query language

The console's lists filter with one query language (C6), the same in
both hosts, and its canonical text is what saved views, job ids and the
agent keep. The console's core parses, prints, completes and evaluates
it; the Actors list (ticket 200) puts it in its query bar.

```text
type:order status:defect,unreadable -forked:yes
type:order state.total=""
turn>40 since:24h key:create:
handler:pay attempt.version:v14 error~"total.toFixed"
```

A term is `field`, an operator and a value. A space is and, between
terms. A comma is or, within one term. A `-` before a term negates the
whole term, so `-status:ok,held` is neither ok nor held. A value is a
word, or text in double quotes (`\"` and `\\` inside) when it holds a
space, a comma or a quote, is empty, or reads as a number or a duration.

| Field | Operators | Values |
| --- | --- | --- |
| `type` | `:` | an actor type of the connection |
| `key` | `:` (a prefix), `~` (contains) | a key |
| `turn` | `:` `>` `<` `>=` `<=` | a number |
| `since` | `:` | a duration (`30s`, `5m`, `24h`, `7d`): active within it |
| `mode` | `:` | the actor's mode |
| `state.<path>` | `=` (or `:`), `>` `<` `>=` `<=`, `~` | a number, or text |
| `status` | `:` | `ok`, `defect`, `unreadable`, `held` |
| `activity` | `:` | `active`, `idle` |
| `version`, `attempt.version` | `:` | a version |
| `attempt` | `:` | `unanswered` |
| `error` | `~` | text in the latest defect's message |
| `handler` | `:` | the latest attempt's method or signal |
| `check`, `job`, `runner` | `:` | a check, a job, a runner |
| `kind` | `:` | `submitted`, `triggered`, `timed`, `open` |
| `result` | `:` | `ok`, `failed` |
| `forked` | `:` | `yes`, `no` |

A state path reads into the state, as its Schema encodes it:
`state.total>100`, `state.lines.0.sku=tea`.

As you type, completion offers the fields where a term starts, and a
field's values after its operator (the connection's types, a field's
set), each with how many of the loaded actors it matches. An error names
its column and puts a caret under the token at fault, with a guess when
one is close (`no field sttus`, did you mean `status`?). The list goes
on showing the query before that token. A term not yet finished, such
as `status:` or `type:order,`, is no error.

Two laws hold for every query, and the console's property tests check
them over generated queries of every operator, value type and
connective:

- **print, then parse, is the identity:** a query printed and parsed
  again is the same query;
- **the canonical text is one per meaning:** terms and values sorted,
  duplicates dropped, so `status:unreadable,defect type:order` and
  `type:order status:defect,unreadable` are one saved view, and the
  canonical text of a canonical text is itself.

No provider filters a query yet (that comes with server-side queries,
ticket 251). Until then the console reads one page of actors, at most
200 across the types the query allows, with each actor's `inspect`
when the query reads its state or mode, and filters that page itself.
It says so: "filtered on this page only" (in gold) when the page is not
every actor. `status`, the versions, attempts, `error`, `handler`,
checks, jobs, kinds, forks and runners parse and complete, but Shem
does not serve their data yet, so a list names them as not filtered.

### Live data

The console's views stay live, the same in both hosts. Its core
names what each view shows: one actor, a type's list, or the counts
in the sidebar, the header and Checks. A write the console makes
invalidates what it wrote, and every view showing it reads again at
once.

| Write | Views that read again |
| --- | --- |
| a call, submit or cancel | the actor's views, its list, the counts |
| a create | its type's list, the counts |
| lost before its answer | the same, since it may have landed |
| refused | none |

An actor's views are its header, its band and its open tab.

The Actors list keeps its rows and its cursor when it reads again. A
row already shown is updated where it is, and new actors wait behind
"N new".

Changes made elsewhere (the CLI, another console, an actor) come from
the provider's events stream, and a turn's end reads its actor again.
Where there is no stream, the console polls `inspect` for the actors a
view shows. The budget is 60 reads a minute at one read every 5 s,
and the interval stretches up to 60 s to fit. A poll that would still
pass the budget is refused before its first read, and the view says
so. On Golem the console never polls, since each `inspect` wakes the
agent, and R reads again by hand.

Two laws hold. A write that lands is shown by every view that shows
it, and by no other actor's view. A view never reads less than every
change it has heard.

## Describing a target

`describe` shows one target in full: an actor's method
(`describe counter add`), a function (`describe fn/greet`), or an actor
(`describe counter`: its constructor, then every method in definition
order). It prints the signature, the definition's description and JSON
`meta`, whether it can be triggered, streams or receives, each part
(key, argument, result, emits, receives, error) as `list` writes it with
its Schema's title, description, examples and default, an example key
and argument, and the lines that call it:

```sh
shem describe counter add
# counter add { by: number } -> number
#   can be triggered
#   key       { start: number }   example {"start":0}
#   argument  { by: number }      example {"by":0}
#   result    number
#   call      shem call counter '{"start":0}' add '{"by":0}'
#   trigger   shem trigger counter '{"start":0}' add '{"by":0}'
#   curl      curl -X POST "$SHEM_URL/counter/arg%3A%7B%22start%22%3A0%7D/add"
#               -H 'content-type: application/json' -d '{"by":0}'
```

(Each command is one line; the `curl` lines are wrapped here.)

An example is the Schema's first `examples` annotation that encodes, or
else the smallest value Effect's arbitrary generates for the Schema from
a fixed seed (`0`, `""`, `[]`, the fewest optional keys), so the same
definitions print the same example every time; it is shown only if it
decodes again. A singleton's key is `null`. Give a Schema an `examples`
annotation to show a value that means something:

```ts
count: {
  argument: Schema.Struct({ to: Schema.Number })
    .annotate({ examples: [{ to: 2 }] }),
  emits: Schema.Number, result: Schema.String
}
```

An example satisfies the Schema, not the implementation: a generated key
names an actor that may not exist yet, and an argument may break a
precondition the code checks. When no example can be made (a Schema with
no generator, such as a plain `Schema.declare`, or filters that reject
every value tried), the line says why and the commands show
`<argument>` in its place. The `shem call` line passes the argument as
one JSON word, quoted for a POSIX shell. A streaming method has no
`trigger` line; a receiving one has no `shem call` line (see Limits),
and its `curl` line sends an NDJSON body:

```sh
shem describe counter feed
#   curl      printf '%s\n' '{"element":0}' |
#               curl -X POST "$SHEM_URL/counter/arg%3A%7B%22start%22%3A0%7D/feed"
#               -H 'content-type: application/x-ndjson' --data-binary @-
```

The `curl` lines use `$SHEM_URL`, or the base `--url` gives; the path is
the route's exact path, the key as the routers spell it. `--json` prints
one document: `kind` (`method`, `function` or `actor`), each Schema as
its JSON Schema (the same as `list --json`), `streams` and `triggers`
(a part not declared, `receives` among them, is left out), `example`
(`key`, `argument`, and a receiving method's `element`) and `commands`,
the same lines as the text:

```sh
shem describe ticker count --json | jq -c .example
# {"key":null,"argument":{"to":2}}
```

`describe` reads the module's definitions only: it never builds the
Layer and sends nothing, so it works on any provider's module Node can
load, and, as `list`, it needs the module also with `--url`. A key in
the target (`describe counter null add`), extra words or `-H` are usage
mistakes; a target that is not there prints the router's words and the
hint, exit 2.

## The OpenAPI document

`schema --openapi` prints the application's HTTP surface as an OpenAPI
3.1 document, for an OpenAPI client generator, an API client or viewer,
or a coding agent with an OpenAPI tool. It is
[`Http.openApi`](/docs/guides/http/#an-openapi-document)'s document:
a path for each actor's create, each method's call, submit and attach,
and each function; the bodies' JSON Schemas from the Schemas (the
dialect `list --json` prints); NDJSON for streams; the headers; and
each status with its body.

```sh
shem schema --openapi > openapi.json
shem schema --openapi | jq -r '.paths | keys_unsorted[]'
# /counter
# /counter/{key}/next
# /counter/{key}/next/receipts
# /counter/{key}/next/receipts/{handle}
# /counter/{key}/add
# ...
# /fn/greet
```

`info` is the `name` and `version` of the `package.json` nearest the
module, with the Shem that wrote it as `x-shem-version`; `--url` (or
`SHEM_URL`) sets `servers`, else there are none:

```sh
shem schema --openapi --url https://counter.example | jq -c '.info, .servers'
# {"title":"shem","version":"0.1.0","x-shem-version":"0.1.0"}
# [{"url":"https://counter.example"}]
```

The document is indented on a terminal and compact in a pipe, and the
same definitions print the same bytes, so it can be committed and CI can
check it: `shem schema --openapi | diff - openapi.json`. As `describe`,
`schema` reads the module only (the Layer is never built, nothing is
sent) and takes no `-H`. The format is required: `--openapi` is the one
format, and Shem's own description, with JSON Schemas, is
`list --json`:

```sh
shem schema
# shem: schema needs a format: --openapi (Shem's own JSON Schemas: shem list --json)
#                          (exit 2)
```

## Trying a target: generated arguments

`try` calls one target many times with arguments generated from its
Schemas, one call at a time, and reports what came back by shape of
argument and kind of outcome. A quick check after a change, before a
commit, or in CI:

```sh
shem try fn/parse [--count n] [--seed s] [--timeout 10s]
                  [--max-elements n] [--json] [--yes]
shem try counter add                   # a fresh actor per case
shem try counter '{"start":0}' add     # one actor, every case in order
```

Take a function whose argument is a string, `{ num: number }` or
`{ list: number[] }`, which fails with `"empty"` on an empty string and,
by a bug, crashes on every list:

```sh
shem try fn/parse --count 12 --seed 815
# shem: error: parse: a defect; its call ends interrupted: Error: lists
#   are not parsed          (stderr: the host's log, once per crash)
# fn/parse, seed 815, 12 calls
# union member string              4  result 3  error 1  interrupted 0  defect 0
# union member { num: number }     4  result 4  error 0  interrupted 0  defect 0
# union member { list: number[] }  4  result 0  error 0  interrupted 4  defect 0
# empty string                     1  result 0  error 1  interrupted 0  defect 0
# non-empty string                 3  result 3  error 0  interrupted 0  defect 0
# .list: empty array               1  result 0  error 0  interrupted 1  defect 0
# .list: one element               1  result 0  error 0  interrupted 1  defect 0
# finding: case 3 (seed 815), union member { list: number[] },
#   .list: empty array: interrupted, not by try (a crash or a provider
#   stop; see the host's log)
#   shem call fn/parse '{"list":[]}'
# ...                      (exit 1)
```

- **Shape classes.** The arguments are generated with Effect's
  arbitrary from `--seed` (a fresh one when absent, always printed); the
  same seed gives the same arguments in the same order. `try` first
  covers each shape class of the argument's type, to a bounded depth:
  each union member and literal, `true` and `false`, an empty and a
  non-empty string, an empty and a one-element array or record, an
  optional field or element absent and present, and the bounds a
  filter declares (`minimum 1`, `maximum 5`, `length 3`). A class no
  generated value has (Effect's arbitrary leaves optional fields out,
  for one) gets a generated value changed at that place. Then random
  values, until `--count` (default 100). With fewer calls than classes,
  the classes not reached are named on stderr. A case counts under every
  class its argument has, so the calls of a report's lines add up to
  more than `--count`; `describe` shows the Schemas they come from.
- **Outcomes.** A result; a typed error (grouped by its value in
  `--json`); an interruption; a defect; refused (the server answered 400
  to a generated argument: the deployment's Schema and the module's
  disagree, or the generator is wrong); timed out (a call past
  `--timeout`, stopped). A stream is read to its end, or stopped after
  `--max-elements` (default 100) and counted as stopped.
- **Findings.** Defects, interruptions `try` did not ask for, refusals
  and timeouts, each with its case, the
  seed, its shape classes, its argument (and a fresh actor's key) and
  the `shem call` line that repeats it (with the `--app`, `--url` or
  `--target` that `try` was given; a fresh actor's as the actor its
  constructor's argument names). Exit 1 if there is one, else 0: a
  typed error is no finding. `try` interrupts none of its calls, so an
  interruption is a crash (an implementation that crashes ends its call
  interrupted, on every provider, its defect logged on the host; a
  result, error or element its Schema refuses to encode is a crash of
  the call too, reported and ended alike on every path) or a provider
  stop: the finding says so, the same on every provider. A defect
  finding is the server's own 500 without `unavailable`, a failure of
  the server itself. In
  process (memory, SQLite) the crash is the host's log line on `try`'s
  stderr.
- **Unavailable calls.** An `Unavailable` is the provider's state, not
  your code's, so it is never a finding, whether its call ran or not.
  `try` reads it from the answer's body (a 503, or a 500 or a stream's
  last line carrying `unavailable`). Each is listed apart: a line
  `N calls unavailable (not exercised)`, then one per call, such as
  `unavailable: case 3 (seed 1), true: fn/slow Exhausted (ran: false)`;
  `--json` lists them as `unavailable`, each with its case, shape, input,
  `kind`, `name`, `reason`, `ran` and `via`. They do not make the exit
  1. When every call was unavailable, nothing was exercised: exit 6.
- **Actors.** `try <actor> <method>` creates a fresh actor per case
  (`POST /<actor>`), its constructor's argument generated too, its
  classes named `key: ...` and `argument: ...`; `try <actor> <key>
  <method>` calls the one actor the key names, in order, so its state
  carries from case to case.
- **Confirmation.** `try` makes real calls. In process on memory
  nothing outlives the command, so it asks nothing. On a persistent
  store, with `--url` or with `--target` it asks on a terminal (`try 100
  calls of counter add on https://...? [y/N]`) and needs `--yes` off
  one; the fresh actors it leaves there are counted on stderr.

With `--json`, one object: `target`, `seed`, `count` (the calls made),
`classes` (each with `shape`, `calls`, `results`, `errors` by value,
`interrupted`, `defects`, `refused`, `timedOut` and `stopped`) and
`findings` (`case`, `shape`, `key` for a fresh actor, `argument`, `end`
and `repeat`):

```sh
shem try fn/parse --count 12 --seed 815 --json | jq -c '.findings[0]'
# {"case":3,"shape":"union member { list: number[] }, .list: empty array",
#  "argument":{"list":[]},"end":{"interrupted":"interrupted, not by try (a crash
#  or a provider stop; see the host's log)"},
#  "repeat":"shem call fn/parse '{\"list\":[]}'"}
```

`try` needs the module, as `list` does (it reads the Schemas), also
with `--url`. No target, a target that is not there, a receiving target,
a Schema with nothing to generate from (a `Schema.declare` without an
arbitrary), a key that does not match the constructor, `--count 0` and
a refused confirmation are usage mistakes (exit 2). An application that
does not start, or a deployment that stops answering part way, exits 3
with the partial report on stdout; 401 or 403 exits 4.

## Comparing providers: `shem check`

Differences between providers are bugs. `shem check` runs one `shem`
command on several providers, each a fresh instance of the application,
and says whether they agree: the same stdout, stderr and exit code.
Everything after `--` is the command, without `shem`:

```sh
shem check -- call counter '{"start":0}' add by:=2
# agree: memory, sqlite (exit 0)
# 2

shem check --providers memory,sqlite,cloudflare-local -- \
  submit counter '{"start":3}' next
# shem: note: memory: this application is on ShemProvider.memory, ...
# agree: memory, sqlite, cloudflare-local (exit 0)
# {"actor":{"actor":"counter","key":"arg:{\"start\":3}"},"method":"next","handle":"handle:#1"}

shem check -- call counter '{"start":0}' fail
# agree: memory, sqlite (exit 1)
# stderr:
# {"error":"nope"}
```

They agree whatever the command's own exit code, which the verdict
shows: check exits 0. When they differ, the providers are grouped by
identical output, each group with its exit code, and each part that
differs is shown as a line diff against the first group's, and check
exits 1. Here a provider that answers `3` to every call:

```text
differ: stdout
memory, sqlite    exit 0
cloudflare-local  exit 0
--- stdout: memory, sqlite
+++ stdout: cloudflare-local
-2
+3
```

- **Providers.** `--providers` takes `memory`, `sqlite`,
  `cloudflare-local` and `golem-local`, comma-separated (default
  `memory,sqlite`), or `all`: memory, sqlite and each provider whose
  package is installed beside the module and whose checks pass (the
  others left out, each with a `shem: note:`). Cluster is not offered.
  The module must leave its provider out, as for `--provider`.
- **Fresh instances.** Each provider gets a new store (a new SQLite
  file, a new Miniflare with its own storage) in a folder of its own
  under the system's temporary folder; the providers run concurrently,
  and the command runs on each as `shem --provider <name>` would run it,
  stdout a pipe (compact JSON). Nothing one run makes is seen by another,
  nor by a second `check`. The folders are removed afterwards; `--keep`
  leaves them and prints where (`shem: kept sqlite: /tmp/.../store.db`;
  memory keeps nothing).
- **Normalization.** Values that differ by nature become numbered
  placeholders, consistently within a run (stdout, then stderr): keys
  made by `create` (`create:#1`), receipt handles (`handle:#1`), timer
  ids (`timer:#1`) and the times a timer reference prints, and the
  `--idempotency-key` a cut-off call prints (`key:#1`). A run that
  prints the same key twice differs from one that prints two keys.
  Nothing else is normalized: an error's words and JSON, the order of
  stream elements and the exit code must agree. `shem: note:` lines are
  shown on stderr, named by provider, and not compared, nor is a crash's
  log line, a function's or an actor handler's (`shem: error: <what
  crashed>: a defect; its call ends interrupted: ...`), which only a
  provider in process (memory, SQLite) prints. Every other stderr line
  is compared, and all of stdout.
- **Not starting.** A provider that cannot start (its tool or package
  missing, Miniflare failing, `--timeout` passed: default `60s`, `5m`
  for golem-local) is named on stderr (`shem: cloudflare-local could
  not start: ...`) and check exits 3, the other providers' verdict still
  on stdout. `all` leaves out a provider whose check fails (its tool or
  package missing), with a note.
- **With `try`.** `shem check -- try fn/parse --json` compares the
  findings of the same generated calls on each provider; `try` asks for
  no confirmation there, the store being check's own. Given no
  `--seed`, `try` would pick a fresh seed on each provider, and its
  reports could never agree, so check picks one seed, gives it to every
  provider and says it on stderr (`shem: note: try's seed 381204, the
  same on every provider (give --seed to choose it)`); with `--json`,
  the verdict's `command` carries `--seed 381204`. A `--seed` you give
  is used as it is, so `--seed 7` repeats a run. The law: on providers
  that behave alike, `check -- try` agrees whether or not a seed is
  given.

With `--json` (check's own; the command's goes after `--`), one object:
`command`, `agree` (the providers that ran agree), `differ` (`exit`,
`stdout`, `stderr`: the parts that differ), `runs` (each provider's
`exit`, normalized `stdout` and `stderr` with its notes, and `ms`, the
command's time; `kept` with `--keep`), `groups` (`providers`, `exit`,
`stdout`, and `stderr` as compared, without notes) and `failed` (each
provider that did not start, with its `error`):

```sh
shem check --json -- call fn/greet name=G
# {"command":["call","fn/greet","name=G"],"agree":true,"differ":[],
#  "runs":[{"provider":"memory","exit":0,"stdout":"\"Hello, G!\"\n","stderr":"","ms":10},
#          {"provider":"sqlite","exit":0,"stdout":"\"Hello, G!\"\n","stderr":"","ms":10}],
#  "groups":[{"providers":["memory","sqlite"],"exit":0,"stdout":"\"Hello, G!\"\n","stderr":""}],
#  "failed":[]}
```

Usage mistakes exit 2: nothing after `--` (or words before it), an
unknown provider, `sqlite:<file>` (check makes the store), a module that
includes its provider, `--url`, `--target`, `--provider`, `-H` or
`--app` in the command (check supplies the place; give `--app` before
`--`), a command that does not run a call against an application
(`check`, `serve`, `dev`, `deploy`, `rollback`, `restart`, `mcp`,
`completion`, `help`, `doctor`, `targets`, `init`, `--version`) and one
reads only the module, alike on every provider (`list`, `describe`,
`schema`). A difference that is a documented limit is reported all the
same: check hides nothing.

One command runs per instance, so a sequence (`create` then `call` the
key it printed, `submit` then `attach`) cannot be compared yet: a
receipt `submit` printed names an instance that is gone when `attach`
runs.

## Create, trigger, submit and attach

Each has one route and one output:

```sh
shem create counter start:=5        # {"key":"create:7d7e3fe3-..."}
shem call counter create:7d7e3fe3-... next
shem trigger counter '{"start":0}' next    # null, once it is kept
shem trigger fn/greet name=Ada --at 2026-12-24T09:00:00Z
# {"function":"greet","timer":"t-91aa3c2e-..."}
shem submit counter '{"start":0}' next | shem attach @-
```

`create` prints `{"key": ...}`; pass that key as it is (`jq -r .key`
extracts it). `trigger` sends `Prefer: respond-async` (and `Trigger-At`
with `--at`, RFC 3339 only) and prints the 202's body: `null`, or with
`--at` the timer's reference, which
[`shem timers cancel`](#cancelling-a-timed-trigger-shem-timers-cancel)
takes to drop it before it fires. A method
or function that streams cannot be triggered (its elements need a
caller): with the module `trigger` refuses it, and without it, over
`--url`, it stops the call the deployment started and says so; both
exit 2. `submit` prints a receipt, and `attach` takes one (a JSON word,
`@file` or `@-`) and waits for the outcome as `call` does. A 202 exits
0. Only an actor's method has receipts: `shem submit fn/<name>` is a
mistake. A receipt with no record (its handle never submitted, or its
record deleted after its retention) fails with `ReceiptNotFound`
(`{"error":{"_tag":"ReceiptNotFound",...}}`, exit 2), as over HTTP
(404). Over `--url`, a call that runs past one request's 50 s bound is
answered "still running", and `attach` (and `shem mcp`'s `attach`)
attaches again until the end, so a long call prints its outcome once
(see [HTTP](/docs/guides/http/#long-calls-still-running)).

Each of these leaves something behind in the application's provider: an
actor, a kept call, a timer. In process, the application lives only as
long as the `shem` command, so:

- On `ShemProvider.memory`, what they leave ends with the process: the
  key `create` printed names nothing the next command can call, a
  receipt has nothing to attach to, and a triggered call may never run.
  `shem` notes it on stderr (`shem: note: this application is on
  ShemProvider.memory, ...`). Run the application with
  [`shem serve`](#serving-shem-serve) and add its `--url`, use a
  persistent store, or call a deployment.
- On a persistent store (`ShemProvider.persistent` over SQLite), they
  are kept, but a timer (`trigger --at`) fires only while some process
  runs the application: the next `shem` command, or `shem serve`. A
  deployment's (`--url`) fire on their own.

## Cancelling a submitted call: `shem cancel`

`shem cancel <receipt>` interrupts the call a receipt names, waits for
it to end, and prints how it ended. The receipt is what `submit`
printed: a JSON word, `@file` or `@-`.

```sh
shem submit counter '{"start":0}' hold --url $SHEM_URL > r.json
shem cancel @r.json --yes --url $SHEM_URL
# {"cancelled":true,"end":{"interrupted":true}}
shem cancel @r.json --yes --url $SHEM_URL
# {"cancelled":false,"end":{"interrupted":true}}
# shem: the call had already ended; nothing was cancelled
shem cancel @r.json --yes --url $SHEM_URL | jq -e .cancelled   # exit 1
shem cancel @r.json --dry-run --url $SHEM_URL
# {"dryRun":true,"route":"POST /counter/arg%3A%7B%22start%22%3A0%7D/hold/receipts/c-.../cancel"}
```

It sends `POST /<actor>/<key>/<method>/receipts/<handle>/cancel`
([HTTP](/docs/guides/http/#cancelling-a-submitted-call)) and exits 0
whenever the call has ended, cancelled or not: `cancelled` says whether
this command ended it, and `end` is the call's end as the wire spells it
(`{"result": ...}`, `{"error": ...}`, `{"interrupted":true}` or
`{"defect": ...}`). When it cancelled nothing (the call had ended, or
the handle was never submitted) stderr says so, and
`| jq -e .cancelled` fails, so a script can tell the two apart.

It keeps one law, on every provider: once `cancel` has answered, every
`attach` of the receipt, and every attachment still waiting, ends as
`end` says. A call still running (before its turn, mid-turn,
mid-stream, parked on a request, across a restart) ends interrupted, so
an attachment waiting on it prints `{"interrupted":true}` on stderr and
exits 1 (a stream's attachment keeps the elements it printed), and the
actor serves it no more. A call that had ended keeps its end: `attach`
still answers it. A second cancel answers `cancelled: false` and the end
the first left. A receipt rebuilt with another method or actor type
interrupts nothing, as `attach` treats it.

- **Confirmation.** Cancelling changes a running call, so off a terminal
  it needs `--yes`; on one (stdin and stderr) it asks
  `cancel <actor> <key> <method> <handle>? [y/N]` on stderr, and any
  answer but `y` cancels nothing (exit 2).
- **`--dry-run`** checks the receipt (and, with the module, that its
  actor and method exist), prints `{"dryRun":true,"route":"POST ..."}`
  and sends nothing. `--yes` with it is a mistake.
- **Memory.** In process on `ShemProvider.memory`, a receipt from an
  earlier command names a call that ended with that command: it answers
  `cancelled: false`, with a note. Serve the application, or use a
  persistent store.
- **Exit codes.** 0 the call has ended; 2 no receipt, one that is not
  JSON or not a receipt, `fn/<name>` (functions have no receipts), a key
  that does not decode (400), an unknown actor or method (404; with the
  module, refused before anything is sent); 3 unreachable; 4 401 or 403;
  5 a provider that cannot cancel (501).

In Effect code the same is `Invocation.cancel(D)(receipt)`, an Effect of
`{ cancelled, end }`; `Http.provider` sends the route.

## Cancelling a timed trigger: `shem timers cancel`

`shem timers cancel <timer>` drops a call triggered at a time
(`trigger --at`, a `Trigger-At` header, `triggerAt`) before it fires.
The timer is the reference `trigger --at` printed: a JSON word, `@file`
or `@-`.

```sh
shem trigger fn/remind to=ops --at 2026-12-24T09:00:00Z --url $SHEM_URL > t.json
# t.json: {"function":"remind","timer":"t-da8a286d-..."}
shem timers cancel @t.json --yes --url $SHEM_URL
# {"cancelled":true}
shem timers cancel @t.json --yes --url $SHEM_URL
# {"cancelled":false}
# shem: the timer was not pending (it fired, was cancelled before, or
#   never existed); nothing was cancelled
shem timers cancel @t.json --dry-run --url $SHEM_URL
# {"dryRun":true,"route":"POST /fn/remind/timers/t-da8a286d-.../cancel"}
```

A reference names where the timer is kept (an actor's method, its key as
Shem prints it, or a function) and an opaque id the provider made: not
the idempotency key (the same key twice makes two timers), and
unguessable, since holding the reference is what lets one cancel. It
sends `POST /<actor>/<key>/<method>/timers/<id>/cancel` or `POST
/fn/<name>/timers/<id>/cancel`
([HTTP](/docs/guides/http/#timed-triggers-cancelled)) and exits 0 either
way: `{"cancelled":true}` when the timer was pending and is now dropped,
`{"cancelled":false}` when it was not (it fired, its call running or
run; it was cancelled before; or it never existed), with a note on
stderr, so `| jq -e .cancelled` tells them apart. A provider that keeps
a fired timer's record may add `"fired"`, its time.

It keeps one law, on every provider: after `{"cancelled":true}` the call
never runs, on that provider, after any restart, at-least-once delivery
included; after `{"cancelled":false}` it ran, runs, or never existed. A
cancel never stops a call that has begun, and nothing else does: a
triggered call has no receipt, so a function's call that has begun runs
to its end on every provider (a submitted call is stopped by
[`shem cancel`](#cancelling-a-submitted-call-shem-cancel), by its
receipt), and a cancel raced against the firing answers `true` exactly
when the call never runs.

- **Finding timers.** [`shem calls --kind timed`](#what-is-kept-shem-calls)
  lists each pending timer with its reference (`--json`), due time and
  idempotency key, an actor's with its actor and key given (`shem calls
  counter '{"start":0}' --kind timed`); `shem inspect` shows an actor's
  timers with their ids.
- **Confirmation.** Off a terminal it needs `--yes`; on one (stdin and
  stderr) it asks `cancel the timer <id> of <target>? [y/N]` on stderr,
  and any answer but `y` cancels nothing (exit 2).
- **`--dry-run`** checks the reference (and, with the module, that its
  actor and method, or function, exist), prints
  `{"dryRun":true,"route":"POST ..."}` and sends nothing. `--yes` with
  it is a mistake.
- **Memory.** In process on `ShemProvider.memory`, a timer set by an
  earlier command ended with that command: it answers
  `{"cancelled":false}`, with a note. On SQLite, one command's timer is
  cancelled by the next. Serve the application, or use a persistent
  store.
- **Exit codes.** 0 answered (`cancelled` true or false); 2 no
  reference, one that is not JSON or not a timer reference, a key that
  does not decode (400), an unknown actor, method or function (404; with
  the module, refused before anything is sent), `shem timers` without
  `cancel`; 3 unreachable; 4 401 or 403; 5 a provider that cannot cancel
  (501).

In Effect code a call's `triggerAt` answers the reference, and
`Invocation.cancelTimer(ref)` is an Effect of `{ cancelled }`;
`Http.provider` sends the route.

## Serving: `shem serve`

`shem serve` runs the module's `Http.handler` on a port until you stop
it. Every other command reaches it with `--url`, so keys `create`
printed and receipts `submit` printed stay valid across commands, and
timers fire while it runs; on a persistent store, across its restarts
too, and work that fell due while no server ran fires at the next
start.

```sh
shem serve
# stderr: shem: serving ./dist/app.js at http://127.0.0.1:8787
#         on sqlite .shem/store.db (Ctrl-C stops)
export SHEM_URL=http://127.0.0.1:8787      # in another shell
shem create counter start:=5               # {"key":"create:7d7e3fe3-..."}
shem call counter create:7d7e3fe3-... next # 6, in a later command
```

| Flag | Meaning |
| --- | --- |
| `--port <n>` | the port (default 8787; 0 picks a free one) |
| `--host <addr>` | the address to listen on (default `127.0.0.1`) |
| `--ports-file <file>` | written once listening, removed on a stop |
| `--json` | print the same object on stdout once listening |
| `--store <file>` | the SQLite store (default `.shem/store.db`) |
| `--memory` | no store: nothing outlives the server |
| `--no-inspect` | the inspection routes off (403), also on loopback |
| `--provider <name>` | any provider; `--store f` is `--provider sqlite:f` |

For scripts, `--port 0 --ports-file ports.json` picks a free port and
writes, atomically and once a request would be answered,
`{"url", "port", "host", "provider", "store", "app", "pid"}`; wait for
the file and read `url` from it. `--json` prints the same object as the
one line on stdout, for an agent that starts `serve` in the background.

A module without its provider is served on SQLite, `.shem/store.db`
beside the `package.json` naming it (the folder made if missing), unless
`--store`, `--memory` or `--provider` chooses otherwise; the start line
and the ports file name the provider (`sqlite`, `memory`,
`cloudflare-local`) and its store's absolute path (`null` for memory).
With `--memory`, `serve` notes that nothing outlives the server.

A module with its provider is served on its own Layer's: the start line
and `provider` name it (`memory`, `persistent`, or another platform), and
`store` is `null`, as the Layer chooses it. `--store`, `--memory` and
`--provider` are refused for it (exit 2).

**One process per store.** While `serve` holds a SQLite store, a second
`serve` over it exits 3, and a command that would open it in process
exits 2, each naming the server:

```text
shem: .shem/store.db is served at http://127.0.0.1:8787 (pid 4242); add
--url http://127.0.0.1:8787
```

A store left held by a `serve` that was killed is taken over.

**It verifies no request.** So it listens on `127.0.0.1` unless told
otherwise, and, bound to loopback, it answers only a request whose
`Host` is `localhost`, `127.0.0.1` or `[::1]` (any other gets 403),
so a web page cannot reach it through a name it points at 127.0.0.1
(DNS rebinding). No flag turns that check off. On another host
(`--host 0.0.0.0`) there is no `Host` check, and `serve` warns on stderr
that anyone who can reach the port can call every actor and function.
A reverse proxy in front of a loopback `serve` exposes it the same way.

**Stopping.** Ctrl-C (SIGINT), SIGTERM, or SIGHUP (the terminal it runs
in closed) stops accepting, cuts the open exchanges, and closes the
provider's scope. A call cut off is not ended:
its client exits 3 and prints its idempotency key, as for any lost
connection, and its pending work stays in the store and resumes at the
next start (a receipt `submit` printed then attaches to its end). Then
`serve` exits 0, its normal end; a second signal while it stops exits
130 at once. It does not watch the process that started it: run under
`nohup` or a process manager, it outlives that shell (a `serve` that
[`shem dev`](#developing-shem-dev) started ends with `dev`).

**Restarting.** A module is served in a process of its own behind the
one that holds the port, so [`shem restart`](#testing-recovery-shem-restart)
can stop it, or kill it as a crash would, and start it again over the
same store while the URL stays. An application given to `Cli.run` in
place of a module runs in `serve`'s own process and is not restarted.

**Exit codes.** 0 stopped by a signal; 2 a usage mistake (a bad flag,
or `--url`, `--target` or `-H`, which call a server rather than run
one; `$SHEM_URL` and `$SHEM_TARGET` are left alone; a store flag with a
module that has its provider); 3 nothing could be served (the Layer
failed, the store is served already, or the port is in use or cannot be
bound: `shem: cannot listen on 127.0.0.1:8787: the port is in use`); 1
a failure after it started.

**As a deployment.** Memory, SQLite and Cluster have no platform to
deploy to. For a SQLite application, `shem serve --host 0.0.0.0 --port
8080` in a container, its store on a volume, is the deployment, with
the limit above: no request is verified. A Cluster runner serves HTTP
itself (`ShemCluster.host`'s `http`), so point `--url` at a runner.
Cloudflare and Golem deployments serve themselves; locally,
`shem serve --provider cloudflare-local` puts Miniflare behind the same
port, for tests that should see Durable Objects' behaviour.

**Inspection.** The inspection routes (`GET /<actor>`, read by
[`shem actors`](#live-actors-shem-actors), and `GET /<actor>/<key>`, by
[`shem inspect`](#one-actor-shem-inspect)) are open on a loopback
`serve`: a local developer lists without credentials. `--no-inspect`
turns them off (403, and `shem actors` exits 4). Beyond loopback
(`--host 0.0.0.0`) they answer 403 unless the module gives `Cli.app` an
`inspection` verifier, and then answer what it accepts (401 for what it
refuses):

```ts
export default Cli.app(definitions, layer, {
  inspection: Http.bearer({ token: process.env.SHEM_INSPECT_TOKEN! })
})
```

A reverse proxy in front of a loopback `serve` exposes the open
inspection routes the same way it exposes calls: give such a `serve`
`--no-inspect`, or bind it beyond loopback with a verifier.

## Developing: `shem dev`

`shem dev` is `shem serve` that reloads the application when its
sources change. Each reload is a deploy, in the
[Deploys](/docs/guides/deploys/) guide's sense: the application stops as
`serve` stops and the new code starts over the same store, so actors
keep their state, pending work resumes, and what that guide says of a
deploy holds (every actor moved to the new code, a snapshot read
strictly through the new Schemas, a removed method's work ending
`Unavailable`). It is a
local way to try a deploy before a real one.

```sh
shem dev --build "npm run build"
# stderr: shem: serving ./out/app.js at http://127.0.0.1:8787
#         on persistent (Ctrl-C stops)
# (edit a method; in another shell, the next call runs the new code)
# stderr: shem: reloaded in 1.4 s (build 1.1 s)
```

| Flag | Meaning |
| --- | --- |
| `--watch <path>` | watch this file or folder (repeatable) |
| `--build <cmd>` | build before each reload |
| `--port`, `--host`, `--ports-file`, `--json` | as for `serve` |
| `--store`, `--memory`, `--provider` | as for `serve` |

**What is watched.** `--watch` paths, else the folder of the
package.json above the module, without `node_modules`, `.git` and
`.shem`. With a build, the built module's folder is left out (the build
writes there); with none, the module's folder is watched, so a `tsc
--watch` running elsewhere, or a `.ts` module loaded directly, reloads
on its own. The store the application serves on is left out too,
wherever it is (its SQLite file and the files beside it): its writes
reload nothing.

**Building.** `--build <cmd>`, else `"shem": {"build": "..."}` in
package.json, else none. The build runs in the package.json's folder
once before the first start, then after each quiet moment (changes are
batched), its output on stderr. A change during a build starts one more
build after it ends, never two at once.

**Reloading.** Node caches ES modules, so each version runs in a `shem
serve` of its own behind dev's port, which stays the same for the whole
session (the `--ports-file` is written once). After a build that
succeeds (or a change, with none), the module is checked in a fresh
process: it loads, and default-exports `Cli.app`. Only then is the
running version stopped and the new one started; requests arriving
meanwhile wait for it, as does one forwarded to the old version just as
it stopped, which it refused. A call in flight is cut off: its client exits 3
and prints its idempotency key, as for any lost connection, and its work
resumes under the new code, where a receipt `submit` printed attaches
to its end.

**No time limit.** The front adds none to what it relays. `?events` on
a quiet application, a receiving call's stream, and an answer that
takes many minutes each last as long as their client and the running
version do. Node's `fetch` would otherwise cut each at 300 s.

**When a reload fails.** A build that fails, or a module that does not
load or is not `Cli.app`, leaves the previous code serving:

```text
shem: reload failed: src/counter.ts(12,3): error TS2322 ...;
      still serving the previous code
```

A new version whose Layer fails to start leaves none running: until the
next good change, every request is answered 503, an `Unavailable`
`NotStarted` (`ran: false`: nothing reached an application) naming the
actor or function the request's path addresses, else Shem's own
`version switcher (shem dev)`. A `shem` client exits 1 with it, `shem
try` lists such calls as unavailable (exit 6 if none was exercised),
and `dev` keeps watching.

**For agents.** With `--json`, stdout gets `serve`'s start object, then
one line per reload, so an agent can wait for the reload it caused:

```text
{"url":"http://127.0.0.1:8787","port":8787,...}
{"reloaded":true,"ms":1400}
{"reloaded":false,"stage":"load","error":"cannot load ...: Unexpected end of input"}
```

`stage` is `build`, `load` or `start`.

**Providers.** A module without its provider is served as `serve`
serves it: on `.shem/store.db` by default (out of what is watched), or
as `--store`, `--memory` or `--provider` choose, each version's `serve`
given the same choice. On a persistent store, state is kept across
reloads. On memory (`--memory`, or `ShemProvider.memory` in the Layer)
each reload starts empty, and a note says so. A choice for a module
whose Layer includes its provider is refused before the first start
(exit 2).

**Exit codes.** As `serve`'s: 0 stopped by a signal; 2 a usage mistake
(`serve`'s, a `--watch` path that does not exist, or an empty
`--build`); 3 the first build or start failed (later failures never
end `dev`); 1 unforeseen.

## Testing recovery: `shem restart`

Durability is the claim; `shem restart` lets you test it when you want
to rather than wait for a crash. It stops the application behind a
`shem serve` or `shem dev` and starts it again over the same store, and
returns once the new application answers. The port and URL stay, the
`--ports-file` is not rewritten, and requests sent meanwhile wait for
the new application.

```sh
shem submit nap '{"id":"a"}' run id=a millis:=2000 > receipt.json
shem restart --crash --url $SHEM_URL
# {"restarted":true,"crash":true,"ms":355}
shem attach @receipt.json --url $SHEM_URL
# "marked a"        (the call's end: its timer rearmed, its work resumed)
```

| Flag | Meaning |
| --- | --- |
| `--crash` | stop as a killed process: no finalizers, no last writes |
| `--dry-run` | say what would be restarted; restart nothing |
| `-L`, `-C`, `-E <env>` | Golem: one actor, in that environment |
| `--yes` | restart in a non-local Golem environment |

**Graceful or crash.** Without `--crash` the application stops as
`serve` stops on a signal: its finalizers run and its pending work stays
in the store. With `--crash` its process is killed (SIGKILL): nothing
more runs or is written, and what the last turn had not saved is lost.
Either way, the new application resumes what the store kept (see
[Durability](/docs/guides/durability/)): unfinished requests are sent
again, triggers applied, timers armed. A call in flight is cut off: its
`shem` client exits 3 and prints its idempotency key, and its work
resumes in the new application, where a receipt `submit` printed
attaches to its end. That is what a recovery test checks.

This is why `serve` runs a module in a process of its own, behind the
one that holds the port, as `dev` runs each version: only a process of
its own can be killed as a crash kills it. The restart goes through an
admin route that only `serve` and `dev` have; no deployment's router
has it, so against one `restart` says so:

```text
shem restart --url https://example.com
shem: https://example.com is not a shem serve or dev (deployments
      have no restart route)                                (exit 2)
```

**One actor.** `shem restart <actor> <key>` restarts one actor where
its provider can:

- **SQLite**: not offered (one provider holds every actor; exit 2,
  pointing at the whole-application form).
- **cloudflare-local** (`shem serve --provider cloudflare-local`): the
  actor's Durable Object evicted, as Cloudflare evicts one: what it had
  not committed is lost, and it is restored from its storage when next
  reached; a call in flight on it reconnects and hears its real end,
  its invoke kept before its first turn. Graceful and `--crash` are the
  same there. `"cut"` is whether a turn of the object's was under way,
  read in the same synchronous step as the eviction (the Worker and the
  object share an isolate in Miniflare, which this relies on). The whole
  application is Miniflare stopped and started over its kept storage.
- **golem-local** (`shem serve --provider golem-local`): the actor's
  agent on the server `serve` deployed to, interrupted and resumed, or
  with `--crash` a simulated crash, as the Golem form below does, and
  with the same `"cut"`; `serve` says each on its stderr
  (`shem: restarted ShemCounter("arg:\"a\"") in 0.3 s: Golem's oplog
  records no interruption, so it cut nothing`). A Golem command that
  fails exits 3, naming it.
- **Golem**: with `-L`, `-C` or `-E <env>` (no `--url`), a pass-through
  to the Golem CLI on the actor's agent (`Shem<Actor>("<key>")`):
  `golem agent interrupt` then `resume`, or `golem agent simulate-crash`
  with `--crash`. `"cut"` is read from the agent's oplog after the
  command: `true` when it records an interruption after the index read
  before it. Golem drops an interrupt of an idle agent and records
  nothing, and Shem's actor agents are idle between turns, so a restart
  between turns answers `"cut": false` with a note. With `--crash` it is
  `null`, with a note: Golem keeps no record of a simulated crash, so
  whether it cut an invocation cannot be told. An actor answers before
  its invocation's tail ends, so a restart right after an answer may
  cut that tail, and answer `"cut": true`. A non-local environment needs
  `--yes`, and
  `--dry-run` prints the Golem commands without running them:

```sh
shem restart counter null --crash -L --dry-run
# {"restarted":false,"actor":"counter","key":"arg:null","crash":true,
#  "run":["golem agent simulate-crash -L 'ShemCounter(\"arg:null\")'"]}
```

Memory keeps nothing to restart over, so `restart` refuses it. Deployed
Cloudflare and Effect Cluster are not restarted from here: see
[What differs between providers](/docs/providers/#what-differs-between-providers).
On a store, the whole application's answer also counts what the new
application found kept and took up: `"kept": {"requests", "triggers",
"timers", "functionCalls"}`, requests sent again (submitted calls not
yet delivered, and actors' own requests), triggers to apply, timers
armed, and function calls kept (triggered, or at a time):

```sh
shem restart --url http://localhost:8787
# {"restarted":true,"crash":false,"ms":410,
#  "kept":{"requests":0,"triggers":0,"timers":1,"functionCalls":1}}
```

`"cut"` means the same on every provider: a turn was under way and the
restart cut it. A call waiting on a function is not a turn, and gives
`"cut": false`. A cut turn's work resumes, with its effect once, and
its caller hears its answer. Golem replays the turn and finishes it;
cloudflare-local keeps a caller's invoke before its first turn, so a
turn cut before its write runs again, once, when the caller reconnects.

**Exit codes.** 0 restarted (also `"cut": false` or `null`); 2 a usage mistake
(no `--url`; a server without the restart route; the one-actor form
where it is not offered; an application on memory; a key that is not a
key; a non-local Golem environment without `--yes`); 3 the server
cannot be reached, the new application did not start (the server
then answers 503, an `Unavailable` `NotStarted`, until restarted again
or stopped), or the application behind `serve` on golem-local refused
one actor's restart (502, naming why); 1 a
Golem command that failed, or anything unforeseen.

## Deploying to Cloudflare: `shem deploy cloudflare`

`shem deploy cloudflare` turns the application module into a Cloudflare
Worker and deploys it with Wrangler, then prints the Worker's URL, so
every other command reaches it with `--url`. The module must leave its
provider out, `Cli.app(definitions, implementations)`: the Worker
supplies its own. You need `shem-cloudflare` and `wrangler` installed in
the project (`npm install shem-cloudflare` and `npm install -D
wrangler`).

```sh
export SHEM_URL=$(shem deploy cloudflare --yes)
# stderr: shem: building the Worker from ./dist/app.js in .shem/deploy/cloudflare/
#         shem: wrote ./wrangler.jsonc
#         shem: warning: the Worker serves the application's routes to
#               anyone with its URL (the generated entry verifies no request)
#         shem: running wrangler deploy
#         (Wrangler's own output)
shem call counter '{"start":0}' next
# 1
```

One deploy is one local action: generate, bundle, then Wrangler's one
deploy command.

1. **The entry** is generated from the module (shem-cloudflare's
   `hostApp`, the entry `--provider cloudflare-local` runs) and bundled
   with esbuild as cloudflare-local bundles it, into
   `.shem/deploy/cloudflare/`. Those files are rewritten on every deploy:
   do not edit them. A module that imports a Node module a Worker does
   not have stops the bundle, naming the import (exit 2).
2. **The startup check.** The bundle is started once on Miniflare: a
   `functions` Layer that fails as the Worker starts is reported with its
   error before anything is uploaded (exit 3), where `wrangler deploy`
   would refuse it after the upload.
3. **The config.** Without a Wrangler config in the project (the folder
   of the nearest `package.json`), `wrangler.jsonc` is written once: the
   name, `main` (the bundle), the compatibility date and the flags
   `nodejs_compat` and `enable_request_signal`, the Durable Object
   binding `SHEM` to the class `ShemActor`, and that class declared in
   `exports` with `"storage": "sqlite"` (Cloudflare's declarative form
   for new Workers, in place of the `migrations` array). From then on
   the file is yours: `deploy` never rewrites it and only checks the
   binding and that the class is declared, in `exports` or by a
   migration (without either, exit 2 naming it). A `main` other than
   the generated bundle is taken as your own entry and deployed as it
   is, with a note.
4. **`wrangler deploy`** runs, its output passed through on stderr; the
   URL and the version it reports are read back.

Every actor type and every function lives in the one class `ShemActor`,
so adding, renaming or removing an actor type is no Durable Object
lifecycle change: the config does not change. What a redeploy does to running
actors is the provider's rule ([Cloudflare](/docs/providers/cloudflare/)):
each object adopts the new code when it next starts.

| Flag | Meaning |
| --- | --- |
| `--name <n>` | the Worker's name (default: the config's, else `name`'s) |
| `--entry <file>` | a Worker entry you wrote, in place of the module's |
| `--dry-run` | build, run `wrangler deploy --dry-run`; upload nothing |
| `--outdir <dir>` | where `--dry-run` writes |
| `--temporary` | a temporary account, no sign-in; claim it in 60 minutes |
| `--yes` | do not ask before deploying |
| `--json` | print the deployment as JSON |

The name defaults to the Wrangler config's, else package.json's `name`
made a Worker's (`@me/Counter_App` is `counter-app`). With `--entry` the
module is not read: your entry is bundled, checked and deployed as a
generated one is. `--outdir` defaults to `.shem/deploy/cloudflare/dry-run`.
`--temporary` needs Wrangler 4.102.0 or later, and fails if Wrangler has
credentials.

On a terminal `deploy` says what it will deploy (the name, the account
Wrangler is signed in to, whether `wrangler.jsonc` is new) and asks;
`--yes` skips the question, and off a terminal it is required (exit 2
without it, before anything is built). `--dry-run` never asks, writes
nothing outside its outdir and `.shem/`, and prints the outdir:

```sh
shem deploy cloudflare --dry-run
# stderr: ... shem: running wrangler deploy --dry-run
#         Total Upload: 2078.33 KiB / gzip: 431.97 KiB
#         ...
#         --dry-run: exiting now.
# .../.shem/deploy/cloudflare/dry-run
#   (entry.mjs, worker.mjs, wrangler.jsonc, and Wrangler's own build in wrangler/)
```

With `--json`, stdout is one object, for a script:

```sh
shem deploy cloudflare --yes --json
# {"provider":"cloudflare","name":"counter-app",
#  "url":"https://counter-app.example.workers.dev",
#  "version":"5c1e...","temporary":false}
```

`version` is the version id Wrangler reports; `--temporary` adds
`claimUrl` and `expires`, and says the claim URL on stderr. A dry run's
object is `{"provider":"cloudflare","dryRun":true,"outdir","config",
"writes"}`, `writes` naming the project files a real deploy would
write (a new `wrangler.jsonc`). `--target <name>` records the URL and
the platform in that [named target](#named-targets---target).

:::caution[Open to anyone with the URL]
The generated entry serves the application's routes without verifying
any request, so anyone with the Worker's URL can call it; `deploy` warns
of this on stderr. To protect it, deploy an entry of your own with
`--entry` that wraps the Worker with `Http.verified`.
:::

Versions, secrets, logs and sign-in stay Wrangler's; the deployments
and a rollback are `shem deployments` and `shem rollback`
([below](#deployments-and-rollback-shem-deployments-shem-rollback)). `shem
deploy` alone, or with another word, is a usage mistake naming
`cloudflare` and `golem`; memory, SQLite
and Cluster have no platform to deploy to, and it points at `shem serve`.
`--url`, `--header` and `--provider` are refused: `deploy` calls no
application.

**Exit codes.** 0 deployed (or the dry run built); 1 Wrangler refused
the deploy for another reason, its reason on stderr; 2 a usage mistake
(the command line, no module, a module with its provider or one a
Worker cannot bundle, no name, a config without the binding, not on a
terminal without `--yes`, Wrangler or shem-cloudflare not installed,
each with how to fix it); 3 the Worker did not start (on Miniflare, or
as Cloudflare refused it), or Cloudflare could not be reached; 4
Wrangler is not signed in or its credentials were refused (`--temporary`
deploys without them).

## Deploying to Golem: `shem deploy golem`

`shem deploy golem` turns the application module into a Golem
component, deploys it with Shem's Golem deploy, then prints the URL of
Shem's router, so every other command reaches it with `--url`. You need
the `golem` CLI (Golem 1.6) and `shem-golem` installed in the project
(`npm install shem-golem`). The module is found as every command finds
it, and must leave its provider out (`Cli.app(definitions,
implementations)`): the component supplies Golem's.

The files it writes and owns:

- `golem.yaml`, in the project (the folder of the nearest
  `package.json`), written once when there is none: the app (named
  from `package.json`), environments `local` and `cloud`, one component
  whose folder is `.shem/deploy/golem`, the HTTP API deployment that
  serves Shem's router (the agent `ShemHttp`, at
  `<app>.localhost:9006/shem` on the local server), and the
  component's environment for deleting helper agents (Golem's REST API
  URL, and the local server's public admin token). From then on it is
  yours: `deploy` never rewrites it, only reads it. Add a cloud HTTP
  API deployment, a token of your own from a secret, or
  `SHEM_INSPECTION_TOKEN` to open the inspection routes, there.
- `.shem/deploy/golem/`, rewritten on every deploy: the Golem
  application Golem builds (its `golem.yaml` includes yours and the
  generated permission cards, `cards.yaml`, derived from the module's
  actors), the agent entry (`src/main.ts`, which hosts the module with
  shem-golem's `hostApp`: `host({ actors, functions, http: "/shem",
  cleanup })`), the module bundled beside it (`src/app.bundle.js`,
  with `Cli.app` but not the rest of the command line, which is
  Node's), and a `package.json` that pins `effect` to the Golem Effect
  SDK's version, 4.0.0. Your project's `package.json` keeps its own
  `effect`: Golem's build manages that folder's, not yours. Run other
  `golem` commands for the application with `-A
  .shem/deploy/golem/golem.yaml`. `shem init` puts `.shem` in
  `.gitignore`.

A `golem.yaml` whose components have folders of their own (as
shem-golem's does) is deployed as it is, nothing generated: its agent
entries are yours. `--entry <file>` deploys an entry you wrote (one
that calls `host` itself) as the generated component, in place of one
made from the module; it needs a component with the folder
`.shem/deploy/golem` in `golem.yaml`, and gets no generated cards.

```sh
export SHEM_URL=$(shem deploy golem -L --yes)
# stderr: shem: deploying to the local environment with shem-golem's
#               deploy (golem deploy -L): it holds traffic until each
#               changed component's new revision has loaded, then moves
#               Shem's agents to it
#         shem: note: loading a new revision can take minutes on Golem
#               1.6 (on macOS): the deploy waits for it, its steps below
#         (Golem's output, and the deploy's own shem-golem deploy: lines)
# http://shem.localhost:9006/shem
shem call counter '{"start":0}' next
# 1
```

**Why it does more than `golem deploy`.** Golem keeps each agent on the
revision it was made with until it is updated, and loads a revision's
code lazily, on its first use: on Golem 1.6.1 on macOS that load took
from 30 s to over two minutes, past Golem's 60 s cut-off for an HTTP
request. Bare `golem deploy` would leave Shem's actors on their old
code and make the first requests wait for the load. Shem's deploy
(shem-golem's, the same as its `npm run deploy`) holds the switch to the
new deployment until each changed component's new revision has loaded,
falls back to switching back and forward when it cannot hold it, checks
that each component answers with the new revision, and then moves
every Shem agent to it by snapshot, as the
[Golem provider](/docs/providers/golem/) describes.

| Flag | Meaning |
| --- | --- |
| `-L` | Golem's local environment |
| `-C` | Golem's cloud environment |
| `-E <env>` | a named environment of `golem.yaml` |
| `--plan` | say what would change (`golem deploy --plan`); change nothing |
| `--skip-agent-updates` | leave Shem's agents on their revisions |
| `--drain-bound <s>` | the drain's bound across Shem's protocol (120) |
| `--entry <file>` | your own agent entry, in place of the generated one |
| `--yes` | do not ask before deploying |
| `--json` | print the deployment as JSON |

`-L`, `-C` and `-E` pass through to `golem deploy`, and pick the
environment the router's URL is read from; with none, Golem's default
applies (the environment marked `default: true`, else the first).
The URL is the router's HTTP API deployment in that environment: its
`domain`, or its `subdomain` on Golem's local server
(`<subdomain>.localhost:9006`, or the port `localServer` sets) or cloud
(`<subdomain>.apps.golem.cloud`), with the path `/shem`. An environment
without one is a usage mistake naming the missing entry. On the local
server `deploy` first checks that a Golem server answers (exit 3, naming
`golem server run`, when none does).

On a terminal `deploy` asks first (the app, `golem.yaml` and the
environment); `--yes` skips the question, and off a terminal it is
required. `golem deploy` runs with its own `--yes`, as Shem has asked.
`--plan` never asks, runs `golem deploy --plan` and nothing else (no
upload, no switch, no agent moves), and prints Golem's plan as Golem
prints it; with `--json`, `{"provider":"golem","plan": ...}` holds
Golem's plan as `--format json` gives it.

With `--json`, stdout is one object, for a script:

```sh
shem deploy golem -L --yes --json
# {"provider":"golem","environment":"local",
#  "url":"http://shem.localhost:9006/shem","deployment":12,
#  "components":[{"name":"shemapp:main","revision":7}],
#  "agents":{"moved":41,"skipped":false,"failed":[]},"held":true}
```

`deployment` is the deployment made current (`null` on a first deploy,
which has none before it); `components` each component's revision, as
it answered; `agents.moved` the updates asked of Shem's agents below the
new revision, `skipped` true with `--skip-agent-updates`, and `failed`
each agent Golem refused to update or whose update failed
(`{"component", "agent", "reason"}`). `held` says whether traffic was
held until the new code had loaded; `false` with `window`, the
milliseconds the new deployment was current before the switch back,
when the fallback ran. `--target <name>` records the URL and the
platform in that [named target](#named-targets---target).

**Across a change of Shem's protocol** the deploy drains first
([Deploys](/docs/guides/deploys/#on-golem-the-deploy-drains-first)): it
shuts a gate, so every new request is answered 503 `Deploying` with a
`Retry-After`, waits until nothing is in flight (at most
`--drain-bound`, 120 s by default), then deploys, moves every agent and
lifts the gate. Callers get 503 `Deploying` for up to the drain bound
and the move. Such a deploy must go through `shem deploy golem`: after a
bare `golem deploy`, the new code answers 503 `Deploying` until `shem
deploy golem` has moved the agents. Every environment it deploys to
needs a default for the gate's secret in `golem.yaml` (the one `deploy`
writes has it for `local` and `cloud`):

```yaml
secretDefaults:
  local:
    shemDeploy: "{}"
```

With `--skip-agent-updates` the agents stay on their revisions, and the
deploy says `agent updates skipped` on stderr. The router still moves an
actor's agent it addresses; an actor reached only by other actors,
timers or receipts keeps its old code until something moves it. A
function call running during the deploy finishes on the code it began
with (a Golem limit). After a deploy, an actor whose snapshot the new
Schemas cannot read is not hosted and answers `Unavailable`; a method
removed answers 404.

**On the cloud**, the deploy holds traffic and moves agents through
Golem's REST API: set `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`
to the environment's server and a token of yours (the local server's
public admin token is the default, and only works there). The
components' cleanup of helper agents needs the same, given in
`golem.yaml`'s `env` from a secret; `deploy` says so when they are not
set.

**Exit codes.** 0 deployed: the new code loaded and current, and every
Shem agent moved (or `--skip-agent-updates`); or the plan printed. 1
the deploy failed: `golem deploy` failed (a component's build included),
the earlier deployment is still current (stderr names the `golem deploy
--revision <n>` that switches forward; run `shem deploy golem` again
after it, to move the agents), the deployment is current but some agent
was not moved (each named on stderr and in `agents.failed`; the URL is
still printed), or the work in flight did not end within
`--drain-bound` (each agent still in flight named with how long;
nothing deployed). 2 a usage mistake: the command line (`-L`, `-C` and
`-E` together, `--plan` with `--skip-agent-updates` or `--drain-bound`,
`--drain-bound` not more than 0, `--url`,
`-H`, `--provider`, `--entry` with `--app`), a module with its
provider, no module (and no `golem.yaml`, or one whose component is
generated), a module the generated component cannot bundle, `--entry`
without a component in `.shem/deploy/golem`, more than one, a
`golem.yaml` without Shem's router or without its deployment in the
environment, not on a terminal without `--yes`, `golem` missing or not
Golem 1.6, shem-golem not installed, or a build that left a Golem Effect
SDK (`@golemcloud/effect-golem`) other than the one Shem supports, 2.0.5
(Golem 1.6.5's build checks a project's dependencies and may move it;
the deploy builds first, and refuses before anything is uploaded), or a
`golem.yaml` that gives the environment no default for the deploy
gate's secret, `shemDeploy` (the lines to add said, before anything is
built), each with how to fix it. 3
no Golem server answered, or the application did not start on Golem:
its Layer failed as the component initialized (`shem: the application
did not start on Golem: <why>`). The deploy does not wait for a load
that cannot come; if it had switched traffic back, the earlier
deployment stays current, and the `golem deploy --revision` that
switches forward is said. 4 Golem refused the credentials. 130 stopped
(the deploy first switches forward, and says which deployment is
current).

## Deployments and rollback: `shem deployments`, `shem rollback`

`shem deployments cloudflare` lists the Worker's deployments, newest
first, and `shem rollback cloudflare` makes an earlier one current
again. Both pass through to Wrangler (`wrangler deployments list
--json`, `wrangler rollback`) and read no module: the Worker is
`--name`, else the Wrangler config's name, else package.json's, as for
`deploy`, so a folder with only `wrangler.jsonc` is enough.

```sh
shem deployments cloudflare
# 5c1e2a90-0000-4000-8000-000000000003  2026-12-16T10:02:11Z  current  add reset
# 7a9f0c3d-0000-4000-8000-000000000002  2026-12-16T09:00:00Z
# 0b7d44e1-0000-4000-8000-000000000001  2026-12-15T17:40:03Z           first deploy
shem rollback cloudflare --yes
# stderr: shem: running wrangler rollback 7a9f0c3d-0000-4000-8000-000000000002
#         (Wrangler's own output)
#         shem: note: state is not rolled back: each actor keeps its state, and
#               one whose state the earlier code cannot read answers Unavailable
#               (moving back past a change of an actor's state Schema is not possible)
# {"id":"7a9f0c3d-0000-4000-8000-000000000002","created":"2026-12-17T08:00:00Z",
#  "current":true,"message":"shem rollback"}
```

Each line of `deployments` is the version the deployment serves (its
id, which `rollback` takes), when (RFC 3339), `current` on the current
one, and the deployment's message. With `--json` it prints an array of
`{"id", "created", "current", "message"}` (`message` null when there is
none; a split deployment, part of its traffic on each of two versions,
adds `versions`, each id and percentage, and its `id` is the version
with the most).

`rollback` prints the deployment now current, as one such object,
always as JSON. Its `<to>` is an id as `deployments` prints it, or its
start (four characters or more, naming one deployment); left out, it is
the latest deployment before the current that serves one version whole,
as Wrangler picks it. A `<to>` that names no deployment, or names the
current one, is a usage mistake, and so is a Worker with no earlier
deployment.

| Flag | Meaning |
| --- | --- |
| `--name <n>` | the Worker (default: the config's, else `name`'s) |
| `--message <text>` | `rollback`: its message (default: `shem rollback`) |
| `--dry-run` | `rollback`: print what it would make current; change nothing |
| `--yes` | `rollback`: do not ask before rolling back |
| `--json` | `deployments`: print the deployments as JSON |

A rollback changes what serves traffic, so on a terminal it names the
Worker and the deployment and asks; `--yes` skips the question, and off
a terminal it is required (exit 2 without it, before Wrangler is
asked anything). `--dry-run` never asks and prints the deployment it
would make current with `"dryRun": true`. `deployments` only reads and
never asks.

:::caution[State is not rolled back]
A rollback moves the code back, not the state. Every actor keeps the
state it has, and each Durable Object takes up the earlier code when it
next starts. An actor whose snapshot the earlier code cannot decode,
because its state Schema changed since, is not hosted and answers
`Unavailable`, naming it and why, as after a deploy
([Deploys](/docs/guides/deploys/)). So moving back past a change of an
actor's state Schema is not possible; `rollback` says so on stderr each
time.
:::

There is no local form: Miniflare keeps no deployments. Memory, SQLite
and Cluster have no deployments, and the commands point at `shem
serve`.
`--url`, `--header`, `--provider`, `--app` and `--target` are refused,
and so is `--skip-agent-updates` (Golem's: Cloudflare has no agents to
move).

**Exit codes.** 0 listed, or rolled back; 1 Cloudflare refused the
rollback (a rollback across a change of the Durable Object classes,
which for Shem is only the first deploy's), its reason on stderr; 2 a
usage mistake (the command line, `<to>`, no earlier deployment, not on
a terminal without `--yes`, Wrangler or shem-cloudflare not installed);
3 Cloudflare could not be reached; 4 Wrangler is not signed in or its
credentials were refused.

### On Golem: `shem deployments golem`

`shem deployments golem [-L | -C | -E <env>]` lists the deployments
Golem keeps of an environment of `golem.yaml`, newest first, through
shem-golem's deploy library (Golem's REST API: the environment's
deployments, and each one's components). It reads no module: a folder
with `golem.yaml` is enough, and a generated component's application is
read where `shem deploy golem` roots it (`.shem/deploy/golem/`).

```sh
shem deployments golem -L
#   12  -  current  0.0.2
#   11  -
shem deployments golem -L --json
# [{"id":"12","created":null,"current":true,"message":"0.0.2",
#   "revisions":[{"name":"agents:main","revision":7}]}, ...]
```

Each line is the deployment's revision (its id, which `golem deploy
--revision <n>` takes), when Golem says it was made (else `-`), `current`
on the current one, and the version label the deploy gave it. With
`--json` it prints an array of `{"id", "created", "current", "message",
"revisions"}`, `revisions` being each component's revision in that
deployment. With nothing deployed in the environment it prints nothing
(`[]` with `--json`) and says so. On the local server it first checks
that a Golem server answers. On the cloud, `SHEM_GOLEM_API_URL` and
`SHEM_GOLEM_API_TOKEN` give the REST API it reads, as for `deploy`.
Exit codes: 0 listed; 1 Golem's REST API refused otherwise; 2 a usage
mistake (`-L`, `-C` and `-E` together, no `golem.yaml`, an unknown
environment, `golem` missing or not 1.6, shem-golem missing or too old,
`--url`, `--app`); 3 Golem was not reached; 4 its credentials were
refused.

### On Golem: `shem rollback golem`

`shem rollback golem [<to>] [-L | -C | -E <env>]` makes an earlier
deployment of the environment current again, then moves Shem's agents
to it. `<to>` is a deployment revision as `deployments golem` prints
it; left out, it is the latest deployment before the current one.
Golem's rollback switches the environment and loads nothing. Then the
deploy's own move runs (the same step `shem deploy golem` ends with):
every Shem agent (actor, function worker or Shem helper) not on the
rolled-back revision of its component, newer or older, gets a manual
update to it, from its snapshot, applied when the agent is next
idle. Until the move reaches an agent, it
serves its code where it is, as after a deploy.

Across a change of Shem's protocol it goes through the deploy's gate
([Deploys](/docs/guides/deploys/#rolling-back-across-a-protocol)): it
shuts the gate and drains before the switch, at most `--drain-bound <s>`
(120 by default; a drain that does not end switches nothing, exit 1),
and lifts the gate once the move has finished. `<to>` naming the
current deployment finishes the move of a rollback whose process died
after its switch; otherwise it is a usage mistake.

```sh
shem rollback golem -L --yes
# stderr: shem: making deployment 11 current (Golem's rollback: it loads
#               nothing), then moving Shem's agents to it
#         shem-golem rollback: switching environment ... from deployment 12 to 11
#         shem-golem update-agents: agents:main: 2 Shem agents off (2 above
#               it) revision 6; 2 updates asked, 2 applied, ...
#         shem: note: state is not rolled back: ...
# {"id":"11","created":null,"current":true,"message":null,
#  "revisions":[{"name":"agents:main","revision":6}],
#  "agents":{"moved":2,"skipped":false,"failed":[]}}
```

It prints the deployment now current, as `deployments golem --json`
lists it, with `agents`: `moved` (the updates asked), `skipped` (true
with `--skip-agent-updates`, which leaves every agent where it is),
`failed` (each agent Golem would not move, `{component, agent,
reason}`) and `undecodable` (below). `--dry-run` prints the deployment
it would make current with `"dryRun": true` and changes nothing. It
asks first on a terminal; `--yes` skips the question, and off a
terminal it is required. As `deployments golem`, it reads no module.

State is not rolled back here either. A moved actor keeps its state,
and if the earlier code cannot decode its snapshot, the actor is not
hosted and its calls answer `Unavailable` (`StateUndecodable`), as
after a deploy. So once the agents are moved, `rollback golem` asks
each moved actor for its inspection (`golem agent invoke ... inspect`,
which wakes it, so its update applies first) and names each whose
state the rolled-back code cannot read: on stderr and in
`agents.undecodable`, `{component, agent, actor, key, reason}`, with
exit 1. An actor that does not answer is named in `agents.failed`.

Exit codes: 0 rolled back and every agent moved (or skipped); 1 Golem
refused the switch, or the deployment is current but an agent was left
(each named on stderr and in `agents.failed`) or an actor's state does
not decode under it (each named in `agents.undecodable`); 2 a usage mistake (`<to>`
naming no deployment, or the current one; no earlier deployment;
nothing deployed; off a terminal without `--yes`; as `deployments
golem`'s); 3 Golem was not reached; 4 its credentials were refused.

## Coding agents: `shem mcp`

`shem mcp` serves the application to a coding agent over MCP, on stdio,
until the client closes stdin. It is read-only unless you give
`--allow-writes`:

```sh
claude mcp add shem -- npx shem mcp --allow-writes   # Claude Code
shem mcp < /dev/null
# stderr: shem: mcp: 2 actors, 5 functions, read-only (give
#         --allow-writes to call)          (exit 0 when stdin closes)
```

Other MCP clients take the same command in their configuration; a
project's `.mcp.json` (Claude Code's `claude mcp add --scope project`
writes it) looks like this:

```json
{
  "mcpServers": {
    "shem": {
      "command": "npx",
      "args": ["shem", "mcp", "--app", "./dist/app.js"]
    }
  }
}
```

**Tools.** Each tool is one command, its input fixed and its answer the
command's, as JSON:

| Tool | Input | When |
| --- | --- | --- |
| `list` | `target?` (an actor, or `fn/<name>`) | with a module |
| `describe` | `target`, `method?` | with a module |
| `actors` | `actor`, `limit?`, `after?` | always |
| `methods` | `actor` | always |
| `inspect` | `actor`, and `key` or `id` | always |
| `calls` | `actor`, `key`, `id` or `function`; filters, as below | always |
| `events` | `actor?`, `key` or `id`, `wait?`, `limit?` | always |
| `call` | target, `argument?`, `elements?`, `idempotencyKey?` | writes |
| `trigger` | target, `argument?`, `at?`, `idempotencyKey?` | writes |
| `create` | `actor`, `argument?` | writes |
| `submit` | target, `argument?`, `idempotencyKey?` | writes |
| `attach` | `receipt` | writes |

"Writes" are offered only with `--allow-writes` (Gating, below).

`calls` takes `actor` (with `key` or `id` for one actor) or `function`,
or neither for the whole application, and `state?`, `kinds?`,
`idempotencyKey?`, `limit?` and `after?`, as `shem calls`'s flags.
`events` waits `wait` seconds (default 5, at most 60) or until `limit`
events, and answers `{"status": 200, "events": [...], "waited"}`.

The target is named by its form, never guessed: `function` (a name), or
`actor`, `method` and exactly one of `key` (the constructor's argument
as JSON, `null` for a singleton) or `id` (a key as Shem prints it,
`create:...`, as `create` answers). `list` and `describe` answer as
`shem list --json` and `shem describe --json`, and carry MCP's
`readOnlyHint`. The argument is checked by the target's Schema where it
runs, as for any caller.

**Results.** A tool's `structuredContent` is the answer with its HTTP
`status`; the text content holds the same JSON, compact, for clients
that read only text. A call, trigger or submit also carries its
`idempotencyKey`, so an agent can retry a call cut off as the same call.

```text
call {"actor":"counter","key":{"start":0},"method":"add","argument":{"by":2}}
  {"status":200,"result":2,"idempotencyKey":"02da0d3c-..."}
call {"function":"countdown","argument":{"from":3}}
  {"status":200,"elements":[3,2,1],"result":"liftoff","idempotencyKey":"..."}
call {"actor":"counter","key":{"start":0},"method":"feed","elements":[1,2,0]}
  {"status":200,"result":3,"idempotencyKey":"..."}
create {"actor":"counter","argument":{"start":40}}
  {"status":200,"key":"create:..."}
submit {"actor":"counter","key":{"start":10},"method":"next"}
  {"status":202,"receipt":{"actor":{...},"method":"next","handle":"..."},
   "idempotencyKey":"..."}
trigger {"function":"double","argument":2}
  {"status":202,"idempotencyKey":"..."}
trigger {"function":"double","argument":2,"at":"2026-12-24T09:00:00Z"}
  {"status":202,"at":"2026-12-24T09:00:00.000Z",
   "timer":{"function":"double","timer":"t-..."},"idempotencyKey":"..."}
```

Anything not done is a tool error (`isError`), never the server's end:
the wire's body with its status (`{"status":422,"error":"nope"}`, a
400's `issues`, `{"interrupted":true}`, also for a crashed
implementation, a defect's 500), with `hint` on
a 404 (`did you mean counter?`), as `shem` says it on stderr. A mistake
in the input (both `key` and `id`, neither, `elements` for a method
that does not receive, a field the tool does not have) is a 400 in
Shem's words. `{"unreachable": ...}` says that `--url` could not be
reached, or that what answered is not Shem.

**Gating.** Shem cannot tell a method that only reads from one that
writes, so every call is a write. Without `--allow-writes` the write
tools are not listed, and calling one by name answers a tool error that
names the flag; nothing runs.

**Streams.** MCP has no streams, so a stream's elements and its end
come back as one result (`elements`, then `result`). Past
`--max-elements` (default 1000) the stream stops being read, which
interrupts the call as any caller going away does:
`{"status":200,"elements":[first n],"truncated":true}`. A method that
receives takes `elements`, an array sent as NDJSON element lines after
the argument; the request then ends. A client's cancellation interrupts
the call it cancels. `shem mcp` sets no deadline of its own.

**Where it runs.** In process, the module's Layer is built once, at
start, on the provider [`--provider`](#choosing-the-provider---provider)
chooses for a module without its own, and lives until `shem mcp`
ends: what `create`, `submit` and `trigger` leave lasts the session
(on `ShemProvider.memory` too, which the start line notes), and timers
fire while it runs. With `--url`
(and `-H`, the module's `headers`, or `--target`), each tool is a
request to the deployment. Without a module, `list` and `describe` are
not offered, since a deployment has no route that lists its API, and
the start line says so.

**Output and exit codes.** stdout carries MCP's JSON-RPC only; the
start line and any `shem:` message go to stderr, as do the
application's logs (a crash logged on the host, its own `Effect.log`),
each a `shem:` line; nothing else per call. 0
when the client closes stdin (the Layer's scope closed); 2 a usage
mistake at start (no module and no `--url`, a bad `--url`,
`--max-elements` under 1, `--json`, `--idempotency-key` or `--at`, which
are tool inputs here); 3 the application did not start, said once
before serving; 130 on a signal.

The inspection tools, `actors`, `methods` and `inspect`, read only
(`readOnlyHint`) and answer as `shem actors --json`, `shem methods
--json` and `shem inspect --json`, with their `status`. A router
without an inspection verifier answers a tool error, status 403,
saying inspection is off on that server. `calls` and `events` join as
their routes land.

## Coding agents: the skill, `shem skill`

Shem ships a skill for coding agents in the
[Agent Skills](https://agentskills.io/specification) format: a folder,
`shem`, holding [`SKILL.md`](/skills/shem/SKILL.md). It teaches an
agent to use this command line: check the setup with `shem doctor`,
learn the surface with `shem list` and `shem describe`, serve the
application so state outlives a command, call, read stdout, stderr and
the exit code, test with `shem try` and `shem check`, and never deploy
unless asked. `shem skill` prints the copy in the installed package, so
it matches that version of `shem`; `--path` prints its folder:

```sh
shem skill | head -4
# ---
# name: shem
# description: Explore, call, test and debug a Shem application's ...
#   (one line)
# license: Apache-2.0

# install it for Claude Code in this project (~/.claude/skills/ for all)
mkdir -p .claude/skills && cp -r "$(shem skill --path)" .claude/skills/
```

`npx skills add jdegoes/shem` installs it for other agents too (the
`skills` tool finds it in the repository's `shem/skills/`). It reads no
module and calls nothing: it exits 0, or 2 for an unknown flag. The
site's [`llms.txt`](/llms.txt) leads an agent with web access to this
page, the skill and the [output schema](#output-reference).

## A deployment: `--url`

`--url` (or `SHEM_URL`) sends the same requests to a deployed
`Http.handler`, on any provider, and prints and exits exactly as in
process. The module is optional there: without it, calls work, and
`list` and the hint lines do not. With it, its Layer is never built.

```sh
shem call counter '{"start":0}' next --url https://shem.example.com \
  -H "Authorization: Bearer $TOKEN"
```

`-H` sends a fixed header; given twice, both values are sent, as curl
sends them. `-H 'Idempotency-Key: ...'` is the call's key (with
`--idempotency-key` too, a mistake). Each request also carries
`User-Agent: shem/<version>`. `--url` takes an `http://` or `https://`
URL; without its scheme it is a mistake (no scheme is guessed). A
signature over the body, which no fixed header can carry, comes from the
module:
`Cli.app(definitions, layer, { headers })` takes `Http.provider`'s
`headers` (a record, or a function of the body such as
`Http.signHmacSha256`), sent before any `-H`.

```ts
export default Cli.app([Counter], env, {
  headers: Http.signHmacSha256({ header: "x-signature", secret,
    prefix: "sha256=" })
})
```

**How long it waits.** A `--url` command waits as long as its own
bounds say: `--for`, `--limit`, the call's own end, or Ctrl-C. A call
whose answer takes many minutes, and `shem events` on a quiet
deployment, are not cut. Node's `fetch`, or Bun's, would otherwise cut each at
300 s. A connection the server closes is still reported lost (exit 3).
`shem doctor`'s probes keep their own short bounds.

## Named targets: `--target`

A project names the places its application runs in `shem.json`, so a
command need not repeat `--url` and `-H`:

```json title="shem.json"
{ "targets": {
    "staging": { "url": "https://staging.example.com",
                 "headers": { "Authorization": "Bearer ${STAGING_TOKEN}" },
                 "provider": "cloudflare" },
    "prod": { "url": "https://shem.example.com",
              "headers": { "Authorization": "Bearer ${PROD_TOKEN}" },
              "provider": "cloudflare" } } }
```

```sh
shem call counter '{"start":0}' next --target staging   # prints 1
SHEM_TARGET=staging shem call fn/greet name=Ada         # prints "Hello, Ada!"
```

`--target <name>`, else the `SHEM_TARGET` environment variable, picks a
target; there is no default target, so a command without one never
reaches a deployment by surprise. The targets live in `shem.json`, or
under `"shem": { "targets": ... }` in a `package.json`, found walking up
from the working folder: the nearer file wins, and both in one folder is
a mistake (a target is never defined twice).

A target has these keys, and no others (an unknown key is refused,
naming the key it may misspell):

| Key | Meaning |
| --- | --- |
| `url` | the deployment, `http://` or `https://` |
| `headers` | name to value, sent as `-H` sends them |
| `provider` | with a `url`, its platform; without one, where it runs |
| `app` | the module, resolved against the file's folder |

The platforms are `cloudflare`, `golem`, `cluster` and `http`, for the
deploy commands to come; calls do not read them.

`${NAME}` in `url`, a header's value or `app` is replaced by the
environment variable `NAME` when the target is used, and `$${` writes a
literal `${`. Nothing else is expanded (no `$NAME`, no defaults). An
unset variable is a mistake that names the target and the variable, and
nothing is sent:

```text
shem: target "prod" (/work/app/shem.json): its header Authorization names
the environment variable PROD_TOKEN, which is not set          (exit 2)
```

Keep secrets out of the file. A header that carries credentials
(`Authorization`, `Proxy-Authorization`, `Cookie`, or a name holding
`token`, `secret`, `key` or `auth`) with no `${...}` in its value, or a
`url` with a password in it, is warned about on stderr each time it is
used; the command still runs:

```text
shem: warning: target "prod" holds a literal Authorization header; name an
environment variable, ${PROD_TOKEN}
```

A URL's user and password (`https://user:${PASSWORD}@host`) are sent as
Basic authorization, as curl sends them.

Flags win over the target, and the target over the environment: `--url`
over its `url` over `SHEM_URL`; `--app` over its `app` over `SHEM_APP`
and `package.json`; `--provider` over its `provider` over
`SHEM_PROVIDER` and `package.json`. A `-H` of a header the target
names replaces it; any other `-H` is added. The exit codes are the
command's own: an unknown target is 2 (naming the targets there are,
and the closest to a typo), a target's `url` that cannot be reached
is 3, and a target's header refused is 4.

`shem targets` lists them, header names but never their values:

```sh
shem targets
# staging  https://staging.example.com  cloudflare  Authorization
# prod     https://shem.example.com     cloudflare  Authorization
```

The file they are in follows on stderr (`shem: note: from
/work/app/shem.json`). `--json` prints them for a script or a coding
agent, `${...}` left as written:

```json
[{"name":"staging","url":"https://staging.example.com",
  "provider":"cloudflare","headers":["Authorization"],
  "file":"/work/app/shem.json"}]
```

A `url` or `provider` the target does not have is left out. A target
without a `url` runs in process on its `provider` (`memory`,
`sqlite[:file]`, `cloudflare-local` or `golem-local`, a relative file
resolved against the target's file), for a module that leaves its
provider out; `--provider` replaces it, and a target with a `url` and
`--provider` together is a mistake (exit 2):

```json title="shem.json"
{ "targets": { "dev": { "provider": "sqlite:.shem/dev.db" } } }
```

## Retrying a call

Every call carries an idempotency key, a fresh one unless
`--idempotency-key` gives it. Shem gives the key to the call's
implementation (`Idempotency.IdempotencyKey`, and the requests it makes
derive theirs from it). A key you give names the call: an actor's
method called again with it within the callee's window is the same
call, which runs once, and the retry hears its end. Against a persistent
application, `shem call counter '{"start":0}' next --idempotency-key k1`
twice prints 1, then 1 again, and `--idempotency-key k2` then prints 2.
See [Idempotency](/docs/guides/idempotency/) for the law.

A call cut off (Ctrl-C, a signal, a connection lost after the request
was sent) may have run, so `shem` prints its key on stderr:

```text
shem: cut off; to retry it as the same call: --idempotency-key 91be3cf4-...
```

Retry with that key and the retry is the same call: it attaches to the
call if it still runs, or hears its kept end, and nothing runs twice.

## Checking the setup: `shem doctor`

When a first call will not work, `shem doctor` checks the setup the
next command would use, found the same way (`--app`, `--url`, `-H`,
`--target`, `--provider`, `$SHEM_APP`, `$SHEM_URL`, `$SHEM_PROVIDER`,
`package.json`), and prints one
line per check: `ok`, `warn` (it works, but likely not as meant),
`fail`, or `skip` (a check it needs failed, or it does not apply), with
what it found, and for a warning or failure a fix on the next line.

```text
$ shem doctor --app dist/test/cli-app-broken.js
ok    node            v26.0.0
ok    config          no $SHEM_APP, $SHEM_URL, target, or "shem" in package.json
ok    module.found    dist/test/cli-app-broken.js (--app)
ok    module.loads
ok    module.app      0 actor types, 1 function
ok    versions        effect 4.1.2, shem 0.1.0
fail  layer           the application did not start: the database is not there
      fix: make its Layer build (run it alone to see the cause)
skip  definitions     the Layer did not build
skip  provider        the Layer did not build
skip  url             no --url
skip  url.auth        no --url
skip  url.definitions no --url
```

The checks, in order:

- `node`: Node 24 or later (a `.ts` module loads under its type
  stripping).
- `config`: `$SHEM_APP`, `$SHEM_URL` (`http://` or `https://`),
  package.json's `"shem"` and the named target are well formed; a
  literal credential in a target warns; `--provider` with `--url`, or
  with a target that has one, fails.
- `module.found`: a module is named, by which rule (`--app`, a target,
  `$SHEM_APP`, package.json), and the file is there.
- `module.loads`: it imports; a `.ts` module whose relative imports
  name `.js` files is told Node's specifier rule.
- `module.app`: its default export is `Cli.app(...)`, and how many
  actor types and functions it lists.
- `versions`: one copy of effect (the application's is shem's), in
  shem's peer range, and no provider package pinning another effect
  than the one resolved (`shem-golem` pins 4.0.0).
- `layer`: in process, the Layer builds (and closes when doctor ends);
  a module without its provider is built over memory here, as its
  implementations are the same on every provider.
- `definitions`: each listed actor type is hosted and each function
  implemented, and `Http.handler` starts over them.
- `provider`: which provider; `ShemProvider.memory` warns that nothing
  `create`, `submit` or `trigger` leave outlives a command; on SQLite,
  the store file opens for writing. For a module without its provider,
  the one [`--provider`](#choosing-the-provider---provider) chooses,
  checked without starting it: memory warns; sqlite's store opens for
  writing (or its folder can hold it: doctor does not make it) and no
  `serve` holds it; `cloudflare-local` needs `shem-cloudflare`,
  `esbuild` and Miniflare installed; `golem-local` the `golem` CLI, a
  `--golem-server` that answers, and the component generation still to
  come, so it fails. A choice a command would refuse (an unknown name,
  `cluster`, `--provider` for a module with its own) fails.
- `url`: with `--url`, it is reached and answers a `GET /` as Shem (405
  with a JSON `error`, which every Shem router answers).
- `url.auth`: the headers sent are accepted (401 or 403 fails, naming
  `-H` and `Cli.app`'s `headers`).
- `url.definitions`: with a module too, the deployment serves each
  definition it lists.

It changes nothing. In process it builds the Layer, which opens its
store or connects to its database, and closes it. With `--url`,
`layer`, `definitions` and `provider` are skipped (a deployment runs
its own Layer), and `url.definitions` sends, for each actor type, a
create whose body is not JSON, and for each function a call with one:
400 means served, 404 not, and every Shem router refuses such a body
before it creates or calls anything.

```sh
shem doctor --url "$PREVIEW_URL" -H "Authorization: Bearer $TOKEN"
shem doctor --json   # {"ok": false, "checks": [{"id", "status", ...}]}
```

stdout is the report, also when a check fails; `--json` prints it as
one document, `ok` false exactly when a check failed. The exit code is
0 when no check failed (warnings allowed) and 1 when one did; a mistake
in doctor's own command line (an unknown flag, a `--url` without its
scheme, a bad `-H`) is one `shem:` line on stderr and exit 2. A module
that cannot be reached or a deployment that does not answer is a
failed check, not exit 3 or 4.

A Cloudflare or Golem module usually cannot load in Node (it is a
Worker or a Golem component), so check those deployments with `--url`
and, for `url.definitions`, a module that lists their definitions.

## Shell completion

`shem completion <shell>` prints a completion script for `bash`, `zsh`,
`fish` or `powershell` on stdout. Install it once:

```sh
# bash: in ~/.bashrc
source <(shem completion bash)

# zsh: a file named _shem in a folder of $fpath, before compinit runs
shem completion zsh > "${fpath[1]}/_shem"

# fish
shem completion fish > ~/.config/fish/completions/shem.fish

# PowerShell: save the script, then dot-source it from $PROFILE
shem completion powershell > ~/shem-completion.ps1
# in $PROFILE:  . ~/shem-completion.ps1
```

The script completes the commands, their flags, the shells after
`shem completion`, and files after `--app` and after `@` in an argument
(`@arg.json`). In bash, zsh and fish it also completes targets from the
application's module, found as any command finds it (`--app` on the
line, a named target's `app`, `$SHEM_APP`, `package.json`): the actors
and `fn/<name>` functions where a target goes, `null` where a
singleton's key goes (no other key is guessed: a key is JSON), and then
the actor's methods. `create`, `list`
and `submit` take actors, and `describe <actor>` its methods.

```text
$ shem call c<Tab>                     # counter
$ shem call ticker <Tab>               # null
$ shem call counter '{"start":0}' <Tab>
add    fail   feed   next   reset
```

To find targets, each Tab there loads the module (a few hundred
milliseconds) but never builds its Layer or sends a request. A module
that cannot be loaded, or takes longer than half a second, completes
nothing and prints nothing, so a broken module still leaves commands and
flags to complete. With `--url` and no module there are no targets to
complete: a deployment has no listing route. A Cloudflare or Golem module
that Node cannot load completes commands and flags only. PowerShell's
script completes commands, flags and `--app`'s files, not targets.

The script is the same for every application, so `shem completion` needs
no module. A shell it does not name is a mistake (exit 2):

```text
$ shem completion tcsh
shem: completion: "tcsh" is not one of: bash, zsh, fish, powershell
shem: see 'shem completion --help'
```

## Output reference

Every line `shem` writes is one of a closed set of shapes, each with a
JSON Schema (draft 2020-12). `shem output-schema` prints them, and the
site serves the same document at
[`/shem/schema/shem-output.json`](/schema/shem-output.json)
(<https://degoes.net/shem/schema/shem-output.json>). It reads no module
and calls nothing, so it works wherever `shem` is installed:

```sh
shem output-schema --list
# call
# trigger
# ...
# deploy cloudflare
# ...
# output-schema
shem output-schema submit | jq -c 'del(."$defs")'
# {"description":"a receipt, for attach","stdoutJson":"always",
#  "stdout":{"$ref":"#/$defs/Receipt"},
#  "stderr":{"anyOf":[{"$ref":"#/$defs/End"},{"$ref":"#/$defs/Message"}]}}
shem output-schema nosuch
# shem: "nosuch" is no shem command: call, trigger, submit, ...   (exit 2)
```

Each command's entry has `stdout`, the Schema of each stdout line;
`stdoutJson`, when stdout is JSON (`always`, `--json` only, or `never`
for text such as a completion script); `stderr`, the Schema of each
stderr line that is JSON; and, where they apply, `passthrough` (another
program's lines carried unchanged, such as Wrangler's output or the
application's own printing) and `prompt` (the question a command asks
on a terminal, a line ending in `[y/N]`). A subcommand's entry is named
by its words, `deploy cloudflare`. Where a document carries one of the
application's Schemas (`list`, `describe`), it is `JsonSchema`, the
Schema as its JSON Schema. A shape, once documented, changes only by
adding optional fields.

| Command | stdout |
| --- | --- |
| `call`, `attach` | `Answer`; a stream's `Element` lines, then `StreamResult` |
| `trigger` | `null`; `--at` `TimerRef` |
| `submit` | `Receipt` |
| `cancel` | `Cancelled`; `--dry-run` `DryRun` |
| `timers cancel` | `TimerCancelled`; `--dry-run` `DryRun` |
| `create` | `Created` |
| `actors` | the keys (text); `--json` `Actors`, each a `LiveActor` |
| `methods` | a line per method (text); `--json` `Methods`, each a `Signature` |
| `modes` | a line per mode; `--json` `Modes`: `ModeShape`, `ModeTarget` |
| `inspect` | a summary; `--json` `Inspected`; `--state` the state's JSON |
| `calls` | a line per call (text); `--json` `Calls`, each a `KeptCall` |
| `events` | an `Event` line per event delivered |
| `history` | text; `--json` `History`; `--raw` `OplogEntry` lines |
| `console --web` | `shem console: <url>` (text); `--json` `ConsoleOpened` |
| `list --json` | `Listed`; an actor's `ListedActor`; a `Signature` |
| `describe --json` | `Described` |
| `schema --openapi` | `OpenApi` |
| `try --json` | `Report` |
| `check --json` | `Verdict` |
| `targets --json` | an array of `Target` |
| `serve --json` | `Serving`, once listening |
| `dev --json` | `Serving`, then a `Reload` line for each reload |
| `restart` | `Restarted` |
| `deploy cloudflare --json` | `Deployed` |
| `deploy golem --json` | `DeployedGolem`, each agent left a `LeftBehind` |
| `deployments cloudflare --json` | an array of `Deployment` |
| `deployments golem --json` | an array of `DeploymentGolem` |
| `rollback cloudflare` | `Deployment` (`dryRun` with `--dry-run`) |
| `rollback golem` | `RolledBackGolem`, each actor not read an `Undecodable` |
| `init --json` | `Initialized` |
| `doctor --json` | `Doctor` |
| `mcp` | `JsonRpc`, MCP's messages only |
| `completion` | a script (text) |
| `output-schema` | the document, an entry, or (`--list --json`) the names |
| `--version --json` | `Version`, `{"version":"0.1.0"}` |

`Cancelled`'s `end` is a `ResultEnd` (`{"result": ...}`) or an `End`.
A `KeptCall` of a timed call carries its `TimerRef` as `timer`.
`Inspected`'s `mode` is an `InspectedMode`, `{"name", "state", "mode"}`,
nested for a mode with modes of its own, and a harness's `spend` a
`Spend`, `{"unit", "limit", "prompts"}`. `History`'s turns are each a
`HistoryTurn`, their input and the wires they sent each a
`HistoryWire`.

On stderr, `call`, `trigger`, `submit`, `attach`, `cancel`, `timers
cancel` and `create` write
the wire's other ends, `End`: an `Error` (`{"error": ..., "issues"?:
[Issue]}`), `Interrupted` (`{"interrupted":true}`) or a `Defect`
(`{"defect": ..., "unavailable"?: Unavailable}`), as
[HTTP](/docs/guides/http/) describes them, each `Issue` a message and a
path, `Unavailable` what was not available and why; `list`, `describe` and `try`
an `Error` for a name the application lacks. `Unsupported`
(`{"error", "unsupported", "instead"}`, exit 5) is for the inspection
commands, which write it when a provider cannot serve them. Every
command writes Shem's own lines: `shem: <text>`, or with `--json` a
`Message`, `{"shem": <text>, "kind": <kind>}`. The key `shem` never
appears in a wire body, so a reader tells Shem's lines from the
application's by it.

| Kind | Meaning |
| --- | --- |
| `mistake` | a usage mistake (exit 2) |
| `hint` | what the application has, a did-you-mean |
| `note` | a note or a warning |
| `step` | progress: serving, building, reloaded, restarted |
| `cut-off` | a call cut off: retry it with the idempotency key the text gives |
| `unreachable` | no answer from a deployment, or the connection lost (exit 3) |
| `not-started` | the application or a provider did not start (exit 3) |
| `not-shem` | what answered is not Shem (exit 3) |
| `unsupported` | not supported here (exit 5) |
| `failed` | the command's own work failed (exit 1; 4 when not signed in) |
| `unexpected` | a defect of `shem`'s own (exit 1) |
| `warning` | Node's own warning (`--json` only), with `name`, `code` |

```sh
shem call counter alice next --json
# {"shem":"the key \"alice\" is none of: ...","kind":"mistake"}   (exit 2)
shem call fn/greet name=x --url http://127.0.0.1:1 --json
# {"shem":"the connection to http://127.0.0.1:1 was lost: bad port","kind":"unreachable"}
# {"shem":"to retry it as the same call: --idempotency-key 2c1b...","kind":"cut-off"}
#                                                                        (exit 3)
shem --version --json
# {"version":"0.1.0"}
```

The core's CLI tests check every line each command writes in them
against its entry (and the Cloudflare and Golem suites do the same over
Miniflare and the Golem router), so a command added without an entry, or
a line no shape describes, fails them.

## Limits

A method or function that receives elements cannot be called from the
command line yet: its body is NDJSON, which `shem` does not send. With
the module loaded, `call`, `trigger`, `submit` and `try` refuse one (exit 2);
with `--url` and no module, `shem` cannot know, and the deployment
refuses the plain body (`{"defect":"line 1 sent is not an element ..."}`,
exit 1). Call it over HTTP, with `Http.provider`, or with `shem mcp`'s
`call` tool, which takes them as `elements`.

## See also

- [HTTP](/docs/guides/http/): routes, keys and statuses
- [Durability](/docs/guides/durability/): idempotency keys and receipts
