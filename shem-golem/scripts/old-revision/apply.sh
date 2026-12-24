#!/usr/bin/env bash
# Rewrite this app to its earlier build: the same Shem, the same provider and cards, with only the user code different
# (src/app-build.ts says "earlier", which goes into the alarmrun and otick actor types' descriptions), so a deploy of it
# is a revision of its own and the agents it makes fall behind when the current build is deployed (decision 566, the
# coordinator's ruling: the old part checks an app revision falling behind, decision 509, not a Shem version; before,
# this swapped in the provider of before tickets 20 and 26, whose agents could not answer the current router: its
# inbox's `push` and reply addresses had changed). Run in a copy of the app's directory: test.sh's old part, and
# scripts/parallel.mjs, which builds the earlier build once in a copy of its own.
#   bash scripts/old-revision/apply.sh
set -euo pipefail
grep -q '^export const APP_BUILD: "current" | "earlier" = "current"$' src/app-build.ts || { echo "apply.sh: src/app-build.ts does not say the current build as written (update scripts/old-revision/apply.sh)" >&2; exit 1; }
sed -i.bak 's/^export const APP_BUILD: "current" | "earlier" = "current"$/export const APP_BUILD: "current" | "earlier" = "earlier"/' src/app-build.ts
rm -f src/app-build.ts.bak
grep -q '= "earlier"$' src/app-build.ts
