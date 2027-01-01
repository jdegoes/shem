---
name: shem
description: Explore, call, test and debug a Shem application's actors and functions with the shem command line. Use when a project has a Shem application (a module whose default export is Cli.app, or "shem" in package.json) or when the user asks to call, serve, test, check or debug Shem actors and functions.
license: Apache-2.0
---

# Using a Shem application with `shem`

Shem is a TypeScript library of durable actors and functions on Effect.
An application is a module whose default export is `Cli.app(...)`;
`shem` loads it and calls its actors and functions over their HTTP
surface, in process or against a deployment (`--url`). Each command is
one HTTP call: stdout is the answer, stderr everything else, and the exit
code says how it ended. Read the whole command line guide when you need
more than this page: <https://degoes.net/shem/docs/guides/cli.md>.

The examples below use the application `shem init` writes: an actor
`counter` made with `{"start": number}` (methods `next`, and `add` with
`{"by": number}`) and a function `greet` taking `{"name": string}`;
`fail` stands for any method that fails. Each `shem` line states its
exit code when it is not 0.

## 1. Find and check the application

```sh
# one line per check: ok, warn, fail or skip; a fix under each problem
shem doctor
# the same checks as one JSON document
shem doctor --json
```

`shem doctor` exits 1 when a check fails and says how to fix it. It finds
the module as every command does: `--app <module>`, else `$SHEM_APP`,
else `"shem": {"app": "./dist/app.js"}` in the nearest package.json.
Build a TypeScript project first (`npm run build`) when the module is
its output. No application yet? `shem init <folder>` writes one, with
tests, and prints the next commands.

## 2. Learn the surface

```sh
# every actor (with its key's type) and every function
shem list
# an actor's methods and their types
shem list counter
# the same, each Schema as JSON Schema
shem list --json
# one target in full: an example argument and the lines that call it
shem describe counter add
shem describe fn/greet --json
# the HTTP surface as an OpenAPI 3.1 document
shem schema --openapi
```

Start from `shem describe`: it prints a `shem call` line that works.

## 3. Call

A target is `<actor> <key> <method>`, or `fn/<name>` for a function.

- **Key**: JSON, the constructor's argument (`'{"start":0}'`); a
  string key is quoted JSON (`'"alice"'`, not `alice`); `null` for a
  singleton; or a key as Shem prints it (`create:...`, `arg:...`).
- **Argument**: one JSON word (`'{"by":2}'`), `@file`, `@-` (stdin), or
  pairs: `name=Ada` is a string, `by:=2` JSON.

```sh
# prints 2
shem call counter '{"start":0}' add by:=2
# prints "Hello, Ada!"
shem call fn/greet name=Ada
echo '{"name":"Ada"}' | shem call fn/greet @-
# a method's error: {"error":...} on stderr
shem call counter '{"start":0}' fail       # exit 1
# a string key is quoted: '"alice"'
shem call counter alice next               # exit 2
# no such method: stderr names the ones there are
shem call counter '{"start":0}' nxt        # exit 2
```

The other ways to send a call need a store that keeps state (step 4):
`shem create <actor> <argument>` makes an actor with a fresh key and
prints `{"key":"create:..."}`; `shem trigger` sends a call without
waiting for its end; `shem submit` prints a receipt, and `shem attach`
waits for its result (`shem submit ... | shem attach @-`).

## 4. Run it where state is kept

A memory application forgets everything between commands: what
`create`, `submit` and `trigger` leave is gone when `shem` exits
(`shem doctor` warns about it). Serve it, then call it with `--url`:

```sh
# until stopped (Ctrl-C: exit 0); stderr says where it serves
shem serve --port 8787 &
shem create counter '{"start":5}' --url http://127.0.0.1:8787
shem submit counter '{"start":0}' next --url http://127.0.0.1:8787 |
  shem attach @- --url http://127.0.0.1:8787
# interrupt a submitted call; prints how it ended (exit 0 once it has)
shem submit counter '{"start":0}' next --url http://127.0.0.1:8787 |
  shem cancel @- --yes --url http://127.0.0.1:8787
# a call at a time prints its timer's reference; drop it before it fires
shem trigger counter '{"start":0}' add by:=1 --at 2099-01-01T00:00:00Z \
  --url http://127.0.0.1:8787 |
  shem timers cancel @- --yes --url http://127.0.0.1:8787
# the live actors of one type, one key per line
shem actors counter --url http://127.0.0.1:8787
# its methods and their Schemas, as the running application serves them
shem methods counter --url http://127.0.0.1:8787
# the modes and next transitions of the implementation it hosts (none: a note)
shem modes counter --url http://127.0.0.1:8787
# one actor's state, read-only
shem inspect counter '{"start":0}' --state --url http://127.0.0.1:8787
# what is kept for later: receipts, triggers, calls at a time
shem calls --url http://127.0.0.1:8787
# each wire delivered to a counter meanwhile, one JSON line each
shem events counter --for 1s --url http://127.0.0.1:8787
# an actor's turns: kept on Golem only; here, exit 5
shem history counter '{"start":0}' --url http://127.0.0.1:8787   # exit 5
# no application answered
shem call fn/greet name=Ada --url http://127.0.0.1:1    # exit 3
```

`shem serve` keeps a SQLite store (`.shem/store.db`) for a module
without its provider. `shem dev` serves and reloads on each change of
the sources, keeping the store. `shem restart --url <url>` stops and
starts the application behind `shem serve` or `shem dev` over what it
kept, to test recovery. `shem cancel <receipt> --yes` interrupts a
submitted call and prints `{"cancelled":<bool>,"end":<end>}` (exit 0
once the call has ended; `cancelled` false, with a note on stderr, when
it had ended already, so `| jq -e .cancelled` tells them apart); an
attachment waiting on it ends interrupted; `--dry-run` prints the
request and sends nothing. `shem trigger ... --at <time>` prints the
timer's reference, and `shem timers cancel <timer> --yes` drops it if it
has not fired: `{"cancelled":true}` (its call never runs), or
`{"cancelled":false}` (it fired, was cancelled before, or never existed;
exit 0 either way, a note on stderr). `shem actors <actor>` lists the
actors of a type that exist, keys ready for `shem call` (`--json` with their times
and turn); it reads only, and a deployment answers it only for a
verified caller (exit 4 otherwise). `shem methods <actor>` lists a type's
methods as the running application serves them (`--json` their JSON
Schemas), alike on every provider; `shem modes <actor>` the modes
and `next` transitions of the implementation it hosts. `shem inspect
<actor> <key>` shows
one actor without calling it: its state, mode, open calls, what it
serves, timers and outbox (`--state` the state alone, `--json` the
document). `shem calls` lists what the provider keeps for later:
submitted calls (each with its receipt for `shem attach`), triggers
not yet applied and calls at a time with when they are due and their
timer's reference (for `shem timers cancel`)
(`--state ended` the receipts whose calls ended, `--kind`, `--json`).
`shem events [<actor> [<key>]]` follows the wires delivered to actors
(invoke, element, end, ...) as they come, one JSON line each, until
`--limit` lines, `--for` a duration or Ctrl-C: run it beside the calls
to watch (on Cloudflare `--wrangler <worker>`, on Golem `--golem` for
one actor). `shem history <actor> <key>` shows an actor's past turns
(input, wires sent, state after) where its provider keeps a log: on
Golem, the agent's oplog (`--url`, or `--golem`); memory, SQLite, Cluster and
Cloudflare keep none, so it exits 5 there (use `shem inspect`).
`shem console` is the same reading for a person, not an agent: the actors,
one actor's state and the live tail in the terminal (on Bun), or with
`--web` in a browser; it needs the shem-console package, and an agent
reads with the commands above instead.
`--url` also reaches any deployment; a named
target (`--target <name>`, `shem targets` lists them from `shem.json`)
holds its URL and headers.

## 5. Read the result

- stdout carries only the answer: a JSON value; a stream as
  `{"element":...}` lines, then `{"result":...}`.
- stderr carries the call's other end, one JSON line (`{"error":...}`,
  with `issues` when a value does not decode; `{"defect":...}`;
  `{"interrupted":true}`), and Shem's own lines, `shem: ...` (a mistake,
  a hint such as did-you-mean, a note, a log line such as
  `shem: error: ...` for a handler that crashed).
- Exit codes: **0** done; **1** the call failed (its error, a defect, an
  interruption); **2** a usage mistake: fix the command line, key or
  argument (stderr says what); **3** no application answered: check the
  module builds and its Layer starts (`shem doctor`), or the `--url`;
  **4** not authorized: headers are missing or wrong (ask the user;
  do not guess credentials); **5** not supported here: this provider
  or deployment cannot serve the command (stderr says what to use
  instead); **130** interrupted by a signal.

```sh
# {"error":...,"issues":[...]} on stderr
shem call counter '{"start":0}' add by:=x   # exit 2
# stderr: {"shem":"...","kind":"mistake"}
shem call counter alice next --json         # exit 2
# the JSON Schemas of call's stdout and stderr lines
shem output-schema call
# every command that has them
shem output-schema --list
```

With `--json`, a command's document is JSON on stdout (`list`,
`describe`, `doctor`, `try`, `check`, `init`, ...), and Shem's own stderr
lines become `{"shem": text, "kind": ...}`. `shem output-schema` prints
every shape as JSON Schema 2020-12, also at
<https://degoes.net/shem/schema/shem-output.json>: parse against it, not
against the text.

## 6. Test

```sh
# arguments generated to cover each shape of the Schema; exit 1 on a defect
shem try fn/greet
# the same command on several providers, compared
shem check -- call fn/greet name=Ada
```

`shem try` prints a line to repeat each finding. `shem check` runs the
command after `--` on memory and SQLite (`--providers` picks others,
such as `cloudflare-local` or `golem-local`); providers that disagree
are a bug to report. It needs a module without its provider. `--provider
<name>` runs any command on one provider. Each provider's documented
limits are on its page: <https://degoes.net/shem/docs/providers.md>.

## 7. Tools for agents over MCP

`shem mcp` serves the application as MCP tools on stdio (list, describe,
actors, methods, inspect, calls, events; and with `--allow-writes` call,
trigger, create, submit and attach).
Register it with `claude mcp add shem -- npx shem mcp --allow-writes`.

```sh
# read-only; exits 0 when stdin closes
shem mcp < /dev/null
```

## 8. Never without the user asking

- Never deploy (`shem deploy cloudflare`, `shem deploy golem`), roll
  back (`shem rollback cloudflare`, `shem rollback golem`) or pass
  `--yes` unless the user asked for it; `shem deploy cloudflare
  --dry-run` builds without uploading, `shem deploy golem --plan` says
  what would change, and `shem rollback cloudflare --dry-run` and `shem
  rollback golem -L --dry-run` print the deployment they would make
  current. `shem deployments cloudflare --json` lists the Worker's
  deployments, and `shem deployments golem -L --json` the Golem
  environment's (each with its components' revisions), newest first;
  both only read. A rollback moves the code back, not the state: an
  actor whose state the earlier code cannot read answers Unavailable.
- Never put a token on the command line (`-H "Authorization: ..."`)
  when the module's `headers` or a named target (`shem.json`, with
  `${NAME}` read from the environment) can carry it.
- Prefer `--url` against `shem serve` to a deployment the user did not
  name.

## Also

- `shem init <folder>` writes a working application with its tests.
- `shem completion <shell>` prints a completion script (bash, zsh, fish,
  powershell).
- `shem skill` prints this file; `shem skill --path` its folder.
- `shem <command> --help` for every flag; `shem --version`.
- Every docs page is Markdown at its path plus `.md`; the index is
  <https://degoes.net/shem/llms.txt>.
