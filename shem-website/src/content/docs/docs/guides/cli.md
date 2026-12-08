---
title: Command line
description: Invoke an actor's method from a shell with shem run, over the application's Http.handler, and read the answer from its output and exit code.
---

`shem run` invokes one method of one actor from a shell. It calls through
the application's `Http.handler`, so a command means exactly what the same
HTTP call means: same keys, same arguments, same outcomes. Use it to poke
at actors while you develop, or from scripts.

```sh
shem run ./dist/app.js counter 'arg:{"start":0}' next
```

## The application module

`shem run` loads a module whose default export is `Cli.app(definitions,
layer)`: the actor definitions it exposes (over `Http.handler`), and the
Layer that runs them.

```ts title="app.ts"
import * as Cli from "shem/cli"

export default Cli.app([Counter, Harness.Harness], env)
```

The Layer must provide the provider and host every listed actor type, as
`Http.handler` requires. A missing one does not compile. `env` is the same
environment you would give a program; see
[Running a program](/docs/guides/running/).

Build the module first; `shem run` loads the built JavaScript.

## Usage

```text
shem run <module> <actor> <key> <method> [argument as JSON]
```

| Argument | Meaning |
| --- | --- |
| `module` | the built application module |
| `actor` | the actor type's name |
| `key` | the actor id's key: `arg:<constructor argument as JSON>` |
| `method` | the method's name |
| `argument` | the method's argument as JSON; none if it takes none |

A singleton's key is `arg:`. Quote the key and the argument for your
shell, since both hold JSON.

## Output

A method that answers one value prints the HTTP answer's body: the result
as JSON, or an object such as `{ "error": ... }`.

A streaming method prints each element as a line as it arrives, then a
last line for the end:

```sh
shem run ./dist/app.js harness \
  'arg:{"instructions":"Help.","workspace":null}' \
  prompt '{"text":"hi"}'          # elements line by line, then the end
```

Each line is one NDJSON line from `Http.handler`, so you can pipe the
output into a JSON tool.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | the invocation ended with a result |
| 1 | an error, an interruption or a defect, or the app did not start |
| 2 | a usage mistake |

A usage mistake is a module that does not load or does not export
`Cli.app`, no such actor or method, or an argument that does not decode.

:::tip[Scripts]
Because the exit code tells a result from an error, you can chain
`shem run` calls with `&&` and stop at the first one that fails.
:::

## See also

- [HTTP](/docs/guides/http/): routes, keys and statuses
- [Harnesses](/docs/guides/harnesses/)
