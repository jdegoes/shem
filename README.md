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
| [`shem-console/`](shem-console/) | Shem Console (`shem console`): a terminal and a web UI over one core, on Effect UI (the core holds the lists' query language and live data); the terminal UI on Bun with its saved connections and deep links, its token handed over on a pipe, its component set in palette-index theme roles, untrusted text drawn only escaped, a split frame at 140 columns, one key table with write keys that open a dialog or say why not (on the web in one modal dialog frame: its typed confirmation, the turn it would guard, a stale note with R, copy as command, and a refusal or a 501 said apart), Invoke on existing actors on both hosts (the method picked from Shem's served list, its argument as a form from its JSON Schema, checked before it is sent, and the answer checked against the method's schemas), Overview as one scrolling view, its actor detail (the web's header, folded below 120 columns, and the guide's tab strip, each tab it does not draw yet naming its ticket), and its Actors list (the query bar with completion and errors, marks, compare with "add as column", saved views from the palette, the cost notice); the web UI in one frame (top bar, sidebar with counts and saved views, split pane, status bar, key hints offering only what can happen), its Actors list (sort, state columns, marks, compare, saved views as links, the cost notice before a listing that wakes every object), its actor detail (a header as inspected, a band naming the actor's trouble, links opening at it, an ask before an inspect on Golem, an Invocations tab with one invocation's sequence and waterfall, and Modes, Timers, Outbox, Graph and Agent tabs that say what Shem does not serve yet, the Agent tab's budget a bar per running prompt of a loop harness's step spend, the Graph tab's static graph of the type from `?permissions` beside its neighbours), its Events tail (a cap of 1 000 with the last minute's count and rate, pause, a filter, its columns fitted to the card, the sidebar's counts kept current from its stream or aged where a listing is costly, and on a provider with no stream an unsupported state or a budgeted poll) and an Overview, behind a loopback server that holds the tokens, its connections, live views and hosted modules |
| [`shem-website/`](shem-website/) | the website and documentation (Astro and Starlight) |
| [`shem-machines/`](shem-machines/) | Shem's scenarios rebuilt on effect-machine, for comparison |
| [`shem-tickets/`](shem-tickets/) | tickets: bugs and work to do, one file each (format in its `AGENTS.md`) |

Agents: start with [`AGENTS.md`](AGENTS.md), a map of this folder.

Coding agents using a Shem application: Shem's skill,
[`shem/skills/shem/SKILL.md`](shem/skills/shem/SKILL.md), teaches the
`shem` command line (`shem skill` prints it;
`cp -r "$(shem skill --path)" .claude/skills/` installs it for Claude
Code; `npx skills add jdegoes/shem` finds it here). A test in
`shem/test/cli-skill.ts` fails when a command is not mentioned in it.

## Build and test

Prerequisites: Node 24 or later, and `python3` on the `PATH` for the
core's tests (one check of its SQLite store holds the WAL index's locks
through `fcntl`; without `python3` it fails, naming it, and is not
skipped).

Each package installs its own dependencies, TypeScript included. The
providers depend on the core through `"shem": "file:../shem"`, and some
of the core's type tests also type-check the providers' sources, so
install every package before running tests:

Every package runs the same way: `npm test` runs its tests, and
`npm run properties` its property suites (the core, Cluster, Cloudflare,
Golem and the console have them; the console's are its full property
budgets, its timing budgets (the TUI's start within 1 500 ms, or the
`SHEM_CONSOLE_START_BUDGET_MS` a CI job sets: 2 500 on macos-15-intel),
its web walks on Firefox and WebKit, and
its full integration tests, whose cost notice runs on a Miniflare
through `shem-cloudflare`, and its Events walk on a throwaway Cluster
server of `shem-cluster`'s harness, so install those two packages too,
and its actor detail on a throwaway Golem server of `shem-golem`'s
harness, which needs the declared Golem binary. On CI, where the
runners have none, that tier says so and skips; elsewhere a missing
binary fails it).
The console's terminal tests need Bun 1.3.14 or later, and its web tests
Playwright's browsers: `npx playwright install chromium firefox webkit`
there. Its `npm test` runs its tiers in order, waiting for the
console's test lock while another run holds it. That lock is one for
the whole machine, under the OS's temporary directory, so runs from
every worktree queue (`SHEM_CONSOLE_LOCK_DIR` overrides it), first come,
first served: a dead or killed waiter is skipped. The order is unit,
integration, the web walks, the terminal's frames on Bun, parity, then
the acceptance tests that are ready. Integration and the web walks run
their files side by side, up to 8 and 6 at a time
(`$SHEM_CONSOLE_WORKERS` overrides both). A failing tier stops the run with
its name (`test/run.mjs`, `test/tiers.mjs`). `node test/run.mjs
--repeat "<tier>" <n> [--logs <dir>]` runs one tier n times in a row
under the same lock, after the build. It keeps each run's log, and
prints how many runs passed. `npm test -- --changed <base>` (and
`npm run properties -- --changed <base>`) runs only the tiers and test
files the branch's own change reaches, counted from its merge base with
`<base>` and with the working tree and untracked files, and prints which
and why. A change under `src/` or `test/unit/` runs the whole unit tier,
since some unit tests read the sources as text. If the tree moved while
the run waited for the lock, it chooses again; CI runs everything. The
`Console` workflow (`.github/workflows/console.yml`) runs both scripts
on macOS 15 (arm64 and Intel) and on Ubuntu 24.04 (x64 and arm64),
each script a job of its own. `properties` is three jobs there: its
Firefox walks, its WebKit walks and its other tiers. Each runs `npm run
properties -- --tiers <names>`, which runs only the named tiers, and
installs only the browsers it walks in. A job gets 90 min, but 100 for
the Intel runner's Firefox walks. On CI, before its build, each job
times a fixed benchmark in each browser it walks in, against the
Ubuntu x64 runner's, which passes with the bounds as written, and
scales every browser test's timeout by the factor, clamped to 1 to 8,
printed as `[run] factor`.
Locally the factor is 1.
One run goes at a time per branch: a run in progress finishes, and of
the pushes made meanwhile only the newest runs next. On a machine with
Docker, `scripts/linux-test.sh` in `shem-console` runs its `npm test`
(or, given `properties`, `npm run properties`) in an Ubuntu 24.04
container:

```sh
for p in shem shem-cluster shem-cloudflare shem-golem shem-console \
  shem-machines shem-website; do
  (cd "$p" && npm install)
done

for p in shem shem-cluster shem-cloudflare shem-golem shem-console \
  shem-machines shem-website; do
  (cd "$p" && npm test) || break
done
for p in shem shem-cluster shem-cloudflare shem-golem shem-console; do
  (cd "$p" && npm run properties) || break
done
```

Records an earlier Shem version ended are not migrated: they get no
deadline. Shem had no release before this change. (Decided by: John.)
So wipe any store or server a development or test run used before
receipt retention (ticket 32) rather than carry it over: a SQLite file
(delete it), a Miniflare or Wrangler state directory, a Cluster
database, or a Golem server's data (`golem server clean`, on a
throwaway server only). Every package's own tests start from a fresh
store each run.

`node test-all.mjs` (in this folder) runs everything a release needs,
all at once: the core's, Cluster's and Cloudflare's `npm test` and
`npm run properties`, Cluster's `npm run e2e`, Golem's
`npm run test:parallel`, and the machines', the website's and the console's
`npm test` (the console's needs Bun and Playwright's Chromium). It answers
whether `code/` is green:

- **Limits first.** Before anything runs it fails unless the machine has
  the cores of the budget, at least 65,536 open files (`ulimit -n`) and
  2,048 processes per user, an ephemeral port range starting at 40000 or
  above (the runners' port blocks are 20000 to 39999) with at most half
  of it in TIME_WAIT, and 40 GiB free under Golem's root (the OS's
  temporary directory, or `$SHEM_GOLEM_TMP`). It also
  fails, naming each one (`code/<pkg>: dependencies not installed (npm
  run reinstall there)`), unless every package a chosen part runs is
  installed, with those its suites type-check against or build with:
  core's type suites compile every provider's source, and Golem's build
  borrows Cloudflare's esbuild.
- **Builds once, core first.** It holds every package's lock for the
  run and builds core. Then it starts Golem's run, which builds its own
  apps and refreshes its copy of core, and builds Cluster (reinstall,
  build) and Cloudflare (reinstall, typecheck, build) side by side.
- **One elastic CPU budget.** `--budget=<cores>` (default seven eighths
  of the machine's, 28 on 32; the rest is the machine's own, about 3
  cores idle on the 32-core machine, which the run measures over 2 s at
  its start and warns of when it is more than the budget leaves),
  served to every part by one broker
  (`shem/test/budget.mjs`). Golem's run is the long pole, so it asks
  first: its builds and each of its servers are granted ahead of every
  file, up to `--golem=<cores>` at once (default the whole budget). A
  server gives back what it no longer weighs once past its deploy. Every
  file of the seven suites of core, Cluster and Cloudflare is granted
  longest first across all of them, each when its weight fits in what is
  left. Cluster's and Cloudflare's builds, and the machines' and the
  website's `npm test`, each ask as one piece. So the suites use what
  Golem does not hold, and Golem's next server gets what they give back
  as they finish. A file's start-up keeps about a core busy whatever it
  does after, so each grant is charged at least 1.2 cores for its first
  second (from the manifests' smallest files, alone: up to 0.6 s of CPU
  in 0.5 s) and 0.6 for its second (files sampled in a combined run
  used about half a core then), which ramps the files in rather than
  admitting dozens at once past the budget. Files shard and their
  records merge as in their package. Everything runs at nice 19, as
  Golem's servers do, so nothing in the run outranks a server.
- **Each file's checks counted.** Each test file's `ok` lines are
  counted against its package's manifest (`test/manifest.json`, `oks`),
  as on its own; the machines and the website pass by their exit code.
- **Nothing left.** Each suite's folders go under one folder of the run
  (`SHEM_TEST_BASE`), which must be empty at its end. Golem's run
  directory and its servers' must be gone. No process that carries the
  run's id (`SHEM_TEST_ALL_RUN`, inherited by everything it starts) may
  be left. ^C or SIGTERM stops every part, each tearing its own down,
  then checks the same. A folder of the run left without its owner's
  write permission is unlocked, deleted and reported. An error of
  test-all's own, or of a runner's, is reported as a `not ok` line, its
  parts stopped and its folders deleted, never as a stack trace.

`--dry-run` checks the limits and says what would run. `--only=<part>,...`
runs only some parts (`shem/test`, `shem-cluster/e2e`, `shem-golem`,
`shem-website`, ...), a part optionally with its files
(`shem/test=launch+park`); the names are then not checked.
`--logs=<dir>` keeps each part's whole output. Each package's own
`npm test` and `npm run properties` work as before.

The core, Cluster and Cloudflare suites run their test files side by
side through one runner, `shem/test/run-file.mjs`:

- **A CPU budget.** `SHEM_TEST_WIDTH` cores (default seven eighths of
  the machine's, 28 on 32), or a share of one served to several runners
  (`SHEM_TEST_BROKER`, as `test-all.mjs` does). Each file weighs its
  measured CPU time over its wall time, so files that mostly wait on
  timers overlap freely.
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
  own temporary folder, where what is new belongs to other runs. A
  folder left without its owner's write permission fails the file; the
  runner restores the permission to delete it (`test/remove.mjs`), so
  one file's leftovers never stop the run.
- **No server left running.** Each file runs in a process group of its
  own, killed when it ends. A `bin/shem.mjs` process (a `shem serve`
  or `shem dev`) still alive in that group when the file ends fails it.
  Files spawn such servers through `shem/test/children.ts`, which stops
  each on every exit path (a scope's release, then a kill on the
  file's exit or a signal) and checks at the end that none is left.
  The `shem serve` processes a `shem dev` starts run in a process
  group of their own and end with it, even when it is killed (an IPC
  channel); `shem/test/cli-dev.ts` checks that none is left.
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
  number of `ok` lines or leaves files behind is listed at the end, with
  its whole output kept on disk past the run, so a filtered or cut
  console loses nothing: in `~/.shem-test-failures` (or
  `SHEM_TEST_FAILURES`), outside every temporary folder, so a harness
  that fails on what a run leaves in its folder sees none of it; the
  summary names it (`kept: <path>`), and so does `test-all.mjs`'s, beside
  that part's failures.
- **Hangs fail.** A file that prints nothing for longer than its
  deadline (about three times its longest silence measured alone, then
  1.7 times that for a loaded machine, and that times the highest load
  over the cores seen while it ran, when above 1) is hung. The runner prints its
  last lines and what keeps it alive, then kills its process group and
  only that; ^C kills every file's.
- **The gen-try gate** (`shem/test/gen-try-gate.mjs`). The core's,
  Cluster's and Cloudflare's `npm test` first scan `src` and `test` for
  a `try` whose `catch` or `finally` wraps a `yield*` in a generator: in
  Effect 4 a failed or interrupted `yield*` abandons the generator, so
  that `finally` never runs. Use `Effect.ensuring`, `Effect.onExit`,
  `Effect.acquireRelease`, `Effect.catch` or `Effect.matchCause`, or
  justify a `try` whose `catch` or `finally` is only for synchronous
  throws with `// gen-try: <reason>` on its line or the one above (the
  guide's "Cleanup in Effect generators"). `shem/test/gen-try.ts` pins
  the behaviour and checks the gate against a mutant.
- **The conflict gate** (`shem/test/conflict-gate.mjs`). The core's
  `npm test` first fails on a merge's conflict marker (a line starting
  `<<<<<<<`, `|||||||` or `>>>>>>>` and a space, or `=======` alone) in
  any file
  git tracks under `code/` and `research/`, or in `DECISIONS.md` and
  `README.md` (not `node_modules/` or `dist/`). Its `--mutants` plants
  each kind in a copy of a tracked file and requires it flagged, and a
  lookalike (`========`) not.
- **The priority gate** (`shem/test/priority-gate.mjs`). `test-all.mjs`
  first lowers its priority to 19 (`shem/test/priority.mjs`), and only
  when it is above 19: from 20 (`nice -n 19` in a shell itself niced)
  raising it back is refused (EACCES), which ended two runs. The core's
  `npm test` runs the step under `nice -n 19` and `nice -n 20` and
  requires it to go on, the priority unchanged, and from below 19
  requires 19. Its `--mutants` must start below 19 (under `test-all.mjs`
  the lowering case is not checked): a copy calling `setPriority(19)`
  unconditionally must fail the `nice -n 20` case with EACCES, and one
  never lowering must fail the lowering case.
- **Every step runs** (`shem/test/steps.mjs`, ticket 388). A package's
  `npm test` runs the steps of its `test:steps` script one after another
  through this runner, never as an `&&` chain, so a failing step does
  not stop the rest. Each step prints `# step <i>/<n>: ok` or `FAILED
  (exit <c>)`, a summary line names the failed steps, and the run exits
  nonzero if any failed. `npm run test:steps` run directly is the old
  chain, which stops at the first failure.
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
fresh Golem server of its own on free ports, under the OS's temporary
directory (`os.tmpdir()`, or `$SHEM_GOLEM_TMP`, an absolute directory),
and deletes it at the end (`shem-golem/scripts/golem-server.mjs`),
leaving any server on the default ports alone. A failed run keeps that
server's log, gzipped, in `shem-golem-failed/` there, the newest within
5 GB (`SHEM_GOLEM_FAILED_BUDGET_GB`).
`npm run test:parallel` there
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
