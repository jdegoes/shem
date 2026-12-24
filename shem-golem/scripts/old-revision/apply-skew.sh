#!/usr/bin/env bash
# TEST ONLY. Rewrite this app, in a copy of its directory, to this Shem built at the previous protocol
# (src/wire-bodies.ts's TEST_ONLY_PROTOCOL_SKEW 1, PROTOCOL one less): the old part's skew build, whose agents the
# current build's refuse by name until the deploy's move reaches them (decision 566; scripts/old-agents.mjs's
# old-agent-skew-refused). scripts/wire-shapes.mjs fails any tree where the skew is not 0, so no normal build has it.
#   bash scripts/old-revision/apply-skew.sh
set -euo pipefail
from='export const TEST_ONLY_PROTOCOL_SKEW: number = 0'
grep -qxF "$from" src/wire-bodies.ts || { echo "apply-skew.sh: src/wire-bodies.ts does not have the skew at 0 as written (update scripts/old-revision/apply-skew.sh)" >&2; exit 1; }
sed -i.bak 's/^export const TEST_ONLY_PROTOCOL_SKEW: number = 0$/export const TEST_ONLY_PROTOCOL_SKEW: number = 1/' src/wire-bodies.ts
rm -f src/wire-bodies.ts.bak
grep -qxF 'export const TEST_ONLY_PROTOCOL_SKEW: number = 1' src/wire-bodies.ts
# (the deploy library reads the protocol from the package's built JavaScript, wire-envelope.mjs: the same skew there)
fromJs='export const TEST_ONLY_PROTOCOL_SKEW = 0;'
grep -qxF "$fromJs" dist/wire-bodies.js || { echo "apply-skew.sh: dist/wire-bodies.js does not have the skew at 0 as written (npm run build, or update scripts/old-revision/apply-skew.sh)" >&2; exit 1; }
sed -i.bak 's/^export const TEST_ONLY_PROTOCOL_SKEW = 0;$/export const TEST_ONLY_PROTOCOL_SKEW = 1;/' dist/wire-bodies.js
rm -f dist/wire-bodies.js.bak
grep -qxF 'export const TEST_ONLY_PROTOCOL_SKEW = 1;' dist/wire-bodies.js
