#!/bin/bash
# die-probe.sh: run under golem-server.mjs --deploy; POSTs to the ShemHttp router with x-shem-test-die and prints what came back
base="${SHEM_GOLEM_HTTP:?}/shem"
echo "# probe: $base"
for i in 1 2 3; do
  curl -s -o /dev/stdout -w "\n# status %{http_code}\n" -X POST -H "x-shem-test-die: 1" "$base/keyer/1/go"
done
# and one without, for comparison (a path that answers 404)
curl -s -o /dev/stdout -w "\n# status %{http_code} (no header)\n" -X POST "$base/nosuch/1/go"
