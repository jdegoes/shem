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

The core, Cluster and Cloudflare suites run their test files side by
side through one runner, `shem/test/run-file.mjs`:

- **A CPU budget.** `SHEM_TEST_WIDTH` cores (default seven eighths of
  the machine's, 28 on 32). Each file weighs its measured CPU time over
  its wall time, so files that mostly wait on timers overlap freely.
  Files start longest first. `SHEM_TEST_WIDTH=1` runs them one at a time
  in the suite's order, printing each as it runs.
- **A manifest per package** (`test/manifest.json`). It lists every file
  of each suite with the number of `ok` lines it must print (so a file
  that runs nothing fails), its hang deadline, and its measured wall
  time, CPU time and kind. `SHEM_TEST_MEASURE=1` rewrites the measured
  figures.
- **Resources of its own for each file.** Its own `TMPDIR` and
  `SHEM_PROPERTY_SCRATCH`, which must be empty when it ends (each file
  deletes what it makes, through `test/temp`). Its own block of 20 ports
  in 20000 to 40000 (`SHEM_TEST_PORTS`), claimed across every runner on
  the machine; a busy port there fails the file. Miniflare fetches
  nothing (`CLOUDFLARE_CF_FETCH_ENABLED=false`). Its own `TMPDIR`
  covers all a file makes: files make folders with `os.tmpdir()`, which
  reads `TMPDIR` at each call, children inherit it, and no file names a
  temporary path of its own. So the runner does not check the machine's
  own temporary folder, where what is new belongs to other runs.
- **Long property files in shards.** A file the manifest marks
  `shardable` runs as several processes at once, one per 2 minutes of
  its measured wall time (`SHEM_TEST_SHARD_SECONDS`, default 120). These
  files are core `faults` and `interrupts`, Cluster
  `properties-delivery`, and Cloudflare `properties-faults` and
  `properties-consistency`. Each case is
  drawn from a stream of its own (the seed and its index). Every shard
  (`SHEM_SHARD=k/n`) generates the whole list in order and runs the cases
  `i` with `i % n == k`. A shard prints no verdict of its own: it writes a
  record (`test/properties/shards.ts`) with the case count, a hash of the
  list, the cases it ran, its failures and known-bug results, and the
  shapes it saw. The runner merges the records. It fails unless:
  - every shard passed and wrote its record;
  - the counts and hashes agree, with each other and with the whole
    run's (`cases`, `hash` in the manifest);
  - the cases run partition the list;
  - together the shards saw every declared shape.

  It then prints the verdicts as the whole file prints them.
  `SHEM_TEST_SHARDS=n` forces `n` shards (1: whole). At width 1 a file
  runs whole. `SHEM_SHARD_PLANT=i` makes case `i` fail and
  `SHEM_TEST_DROP_SHARD=k` skips shard `k`: each fails the merged run,
  naming the case or the shard.
- **Every failure reported.** Every file runs, and each one's output is
  printed whole when it ends. A file that fails, hangs, prints the wrong
  number of `ok` lines or leaves files behind is listed at the end.
- **Hangs fail.** A file that prints nothing for longer than its
  deadline (about three times its longest silence measured alone, then
  1.7 times that for a loaded machine, and that times the highest load
  over the cores seen while it ran, when above 1) is hung. The runner prints its
  last lines and what keeps it alive, then kills its process group and
  only that; ^C kills every file's.
- **A lock per package** (`shem/test/lock.mjs`). While a package's
  suite, build or reinstall is going, another fails at once, saying
  which process holds it. Cluster's, Cloudflare's and Golem's reinstall
  of `../shem` (and Golem's ordering copy's install and build) fails
  while core is being built, and core's build fails while they copy it.
  Build core first.

`SHEM_TEST_COPIES=2` runs every file beside a copy of itself, to check
that files share nothing.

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
any server on the default ports alone. `npm run test:parallel` there
runs its `npm test` and its three property suites at once, on about ten
such servers (`shem-golem/scripts/parallel.mjs`). They also need the Cloudflare
package's dependencies (for `esbuild`). The website's `npm test` builds the site
and checks its links.

## Where this repository comes from

This repository is synced from a working repository that also holds the
design notes and decision log the package READMEs refer to (for example
"decision 247"). Each sync is one commit whose message names the source
commit it was taken from.

## License

Shem is licensed under the [Apache License, Version 2.0](LICENSE).
