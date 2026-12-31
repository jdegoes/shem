# Agent guide to `code/`

This folder is Shem: a TypeScript library of durable actors and functions
on Effect, its providers, its website, and its tickets. It is also the
whole of the public repository `jdegoes/shem` (synced from a working
repository; see [README.md](README.md)).

## Map

| Folder | What goes there |
| --- | --- |
| [`shem/`](shem/) | The core library. Public modules in `src/shem/*.ts` (`Actor`, `Fn`, `Method`, `Call`, `Mode`, `Harness`, `ClaudeAgent`, `Workspace*`, `Http`, `Mcp`, `Cli`, `ShemProvider`, ...); the engine and plumbing in `src/shem/internal/` (`engine.ts` the pure turn, `node.ts` and `implement.ts` machines and their types, `host.ts` and `launch.ts` hosting, `runtime.ts` the `TestRuntime`). The guide is `src/shem/README.md`. Tests in `test/` (`test/run.mjs` runs them against a plan of `ok -` counts; `*-types.ts` files hold `@ts-expect-error` checks; `test/properties/` the property suites). `examples/` holds live examples. `skills/shem/SKILL.md` is Shem's skill for coding agents (`shem skill`); a new `shem` command adds its line there (`test/cli-skill.ts` fails otherwise). |
| [`shem-cluster/`](shem-cluster/) | The Effect Cluster provider (`src/shem-cluster.ts`), its tests and property suites, and an end-to-end run with three runner processes (`npm run e2e`). |
| [`shem-cloudflare/`](shem-cloudflare/) | The Cloudflare provider: actors as Durable Objects behind a Worker (`src/shem-cloudflare.ts`), tested on Miniflare. |
| [`shem-golem/`](shem-golem/) | The Golem provider as a Golem application (`src/shem-golem.ts`, a second component in `other/`), its permission cards (`npm run cards`, kept in `golem.yaml`), and `test.sh`, the end-to-end checks against a local Golem server. Its own `AGENTS.md` is Golem's generated guide. |
| [`shem-console/`](shem-console/) | Shem Console, run by `shem console [--web]`: one host-free Effect UI core (`src/core/`), a web host (`src/web/`: views, page, loopback backend) and a terminal host (`src/tui/`, on Bun). Tests: `test/unit` (its harness and generators in `harness.ts` and `generators.ts`), `test/integration` (a throwaway `shem dev`), `test/system/web` (Playwright) and `test/system/tui` (`bun test` frames under a pty); `test/harness/` is the harness app, a bare view per host that opens any core Logic by name (test build only). Depends on `shem` (`file:../shem`); nothing depends on it. |
| [`shem-machines/`](shem-machines/) | Shem's scenarios rebuilt on `effect-machine`, for comparison. Not a dependency of anything. |
| [`shem-website/`](shem-website/) | The website and docs (Astro and Starlight), served at <https://degoes.net/shem/>: landing page `src/pages/index.astro`, docs `src/content/docs/docs/`, sidebar order `src/docs-order.ts`, the talk decks `src/pages/talk/index.astro` and `src/pages/open-mic/index.astro` (unlinked; the latter reads its snippets from `shem/test/open-mic.ts`). |
| [`shem-tickets/`](shem-tickets/) | Tickets: bugs, features, docs and test work, one Markdown file each. Format in [`shem-tickets/AGENTS.md`](shem-tickets/AGENTS.md). |
| `.github/workflows/` | GitHub Actions: `pages.yml` deploys the website. |
| `test-all.mjs` | Every package's tests and property suites in one run, under one CPU budget (see [README.md](README.md), Build and test). |

## Prerequisites

- **Node 24** or later (CI uses 24; Cluster's SQLite store uses the
  built-in `node:sqlite`). npm comes with it.
- Each package installs its own dependencies, TypeScript included, and
  the providers depend on the core as `"shem": "file:../shem"` (copied at
  install time), so install every package, and reinstall a provider after
  changing the core.
- **Golem only:** the `golem` CLI and a local server
  (`golem server run --clean -Y`); `shem-golem` borrows `esbuild` from
  `shem-cloudflare`'s dependencies, so install that package first. A
  server another session is using: do not `--clean` it or deploy over it
  without asking.
- **Live Claude Agent example only:** a Claude login
  (`npm run test:live` in `shem` installs the SDK on demand).

## Build and test

Every package runs the same way:

```sh
npm install
npm test             # the package's tests (website: build, then link check)
npm run properties   # its property suites (shem, Cluster, Cloudflare, Golem)
```

`shem-console` also takes `--changed <base>` on both scripts (`npm test
-- --changed origin/main`): it runs only the tiers and test files the
change since `<base>` reaches, and prints which and why (ticket 437).

`shem` also has `npm run build` (to `dist/`). After changing the core,
run its tests and each property suite, then reinstall and test the
providers, then the website. The loops in [README.md](README.md) do all
of it; `node test-all.mjs` runs every package's tests at once.

## Rules for changes

- **Document what you add.** A new operator or public behaviour goes into
  the guide (`shem/src/shem/README.md`) and onto the website, with an
  example and, for operators, its laws.
- **Differences between providers are bugs** (they are fixed; only a
  difference that cannot be fixed is documented, on the website's
  Providers overview). File one as a ticket.
- **Tickets track the work.** Open a ticket for a bug you find, set its
  state as you work, and close it in the commit that fixes it.
- Markdown here is linted with `markdownlint`; keep it clean.
