#!/bin/sh
# Ticket 548's repeat: deploys.walk.ts on Playwright's Linux WebKit, in an arm64 ubuntu:24.04 container (the
# shem-console-linux image of code/shem-console/scripts/linux-test.sh, as the ubuntu-24.04-arm job runs), up to N
# passes, stopping at the first failure. Each run's output is kept in $logs/run-<i>.log on the host.
# usage: repeat.sh <code dir> <logs dir> <n>
set -eu
code=$1
logs=$2
n=$3
name="shem-console-548-$$"
mkdir -p "$logs"
files=$(mktemp)
(cd "$code" && git ls-files --cached --others --exclude-standard -- . ':!tool-composition') > "$files"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -f "$files"; }
trap cleanup EXIT INT TERM
docker run --name "$name" -v "$code:/src:ro" -v "$files:/files:ro" -v "$logs:/logs" \
  -v shem-console-linux-npm:/root/.npm -v shem-console-linux-pw:/root/.cache/ms-playwright \
  shem-console-linux sh -c "
    set -e
    rsync -a --files-from=/files /src/ /work/
    cd /work && git init -q && git add -A
    cd /work/shem && npm ci --silent && npm run build >/dev/null
    cd /work/shem-console && npm ci --silent && npx playwright install webkit >/dev/null && npm run reinstall --silent && npx tsc -p .
    echo \"[repeat] WebKit \$(node -e 'console.log(require(\"playwright-core/package.json\").version)'), \$(uname -m), \$(nproc) cores\"
    i=1; passed=0
    while [ \$i -le $n ]; do
      start=\$(date +%s)
      if SHEM_CONSOLE_BROWSER=webkit npx vitest run --project web deploys.walk > /logs/run-\$i.log 2>&1; then
        passed=\$((passed + 1)); echo \"[repeat] run \$i: passed in \$((\$(date +%s) - start)) s\"
      else
        echo \"[repeat] run \$i: FAILED in \$((\$(date +%s) - start)) s, /logs/run-\$i.log\"; grep -E 'still waiting|Error|×' /logs/run-\$i.log | head -8
        echo \"[repeat] \$passed of \$i passed; stopped at the first failure\"; exit 1
      fi
      i=\$((i + 1))
    done
    echo \"[repeat] \$passed of $n passed\"
  "
