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

## Build and test

Each package installs its own dependencies, TypeScript included. The
providers depend on the core through `"shem": "file:../shem"`, and some
of the core's type tests also type-check the providers' sources, so
install every package before running tests:

```sh
for p in shem shem-cluster shem-cloudflare shem-golem; do
  (cd "$p" && npm install)
done

cd shem && npm test && npm run properties && cd ..
cd shem-cluster && npm test && cd ..
cd shem-cloudflare && npm test && cd ..
```

`shem-golem/test.sh` needs a local Golem server and the Cloudflare
package's dependencies (for `esbuild`).

## Where this repository comes from

This repository is synced from a working repository that also holds the
design notes and decision log the package READMEs refer to (for example
"decision 247"). Each sync is one commit whose message names the source
commit it was taken from.

## License

Shem is licensed under the [Apache License, Version 2.0](LICENSE).
