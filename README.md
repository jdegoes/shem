# Shem

Shem: actors and functions on Effect, with Schemas for everything, and
providers that run them in memory, on SQLite, on Effect Cluster, on
Cloudflare and on Golem.

Shem is an unpublished, provisional preview. Names and behaviour will
change.

## Packages

| Folder | Contents |
| --- | --- |
| [`shem/`](shem/) | the core library, its guide (`src/shem/README.md`) and tests |
| [`shem-cluster/`](shem-cluster/) | the Effect Cluster provider |
| [`shem-cloudflare/`](shem-cloudflare/) | the Cloudflare provider (Durable Objects, tested on Miniflare) |
| [`shem-golem/`](shem-golem/) | the Golem provider, as a Golem application |
| [`shem-website/`](shem-website/) | the website and documentation (Astro and Starlight) |
| [`shem-machines/`](shem-machines/) | Shem's scenarios rebuilt on effect-machine, for comparison |
| [`shem-tickets/`](shem-tickets/) | tickets: bugs and work to do, one file each (format in its `AGENTS.md`) |

Agents: start with [`AGENTS.md`](AGENTS.md), a map of this folder.

## Build and test

Each package installs its own dependencies, TypeScript included. The
providers depend on the core through `"shem": "file:../shem"`, and some
of the core's type tests also type-check the providers' sources, so
install every package before running tests:

Every package runs the same way: `npm test` runs its tests, and
`npm run properties` its property suites (the core, Cluster, Cloudflare
and Golem have them):

```sh
for p in shem shem-cluster shem-cloudflare shem-golem shem-machines \
  shem-website; do
  (cd "$p" && npm install)
done

for p in shem shem-cluster shem-cloudflare shem-golem shem-machines \
  shem-website; do
  (cd "$p" && npm test) || break
done
for p in shem shem-cluster shem-cloudflare shem-golem; do
  (cd "$p" && npm run properties) || break
done
```

The core, Cluster and Cloudflare suites run each test file through
`shem/test/run-file.mjs`, so a hang fails the suite instead of waiting
for ever. A file that prints nothing for longer than its deadline is
hung: a few times the longest it was measured silent, or 2 minutes. The
runner prints the file, its last lines and what keeps it alive, kills it
and every process it started, and fails the suite.

The property suites draw every random choice from the property seed
(`SHEM_PROPERTY_SEED`) and the case, the network's delays, lost
requests and the moment of a restart included, so a failing case
replays from its printed JSON. A wait in a test that gives up is a
failure that names what never came (an interruption point not reached,
a value that never settled, a planned fault that never fell, a runner
that never finished stopping), never a pass of some other case.
No suite runs a failing case again, at its own times or at longer ones:
a case judged on the wall clock is judged on its one run. A timer may
end no sooner than its due time counted from the program's start,
with no margin; and memory, SQLite and TestRuntime's traces are
compared where their actors took their inputs in one order (each
provider decides through one engine, which reports each input), since
two messages with no order between them may come in either order on a
loaded machine.

Golem's tests and properties need the `golem` CLI: each run starts a
fresh Golem server of its own on free ports, under `/private/tmp`, and
deletes it at the end (`shem-golem/scripts/golem-server.mjs`), leaving
any server on the default ports alone. They also need the Cloudflare
package's dependencies (for `esbuild`). The website's `npm test` builds the site
and checks its links.

## Where this repository comes from

This repository is synced from a working repository that also holds the
design notes and decision log the package READMEs refer to (for example
"decision 247"). Each sync is one commit whose message names the source
commit it was taken from.

## License

Shem is licensed under the [Apache License, Version 2.0](LICENSE).
