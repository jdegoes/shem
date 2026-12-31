#!/bin/sh
# The console's tests on Linux, in a Docker container on this machine (ticket 335): what the workflow's ubuntu-24.04
# jobs run, without waiting on CI. `scripts/linux-test.sh [test|properties] [--keep]` from code/shem-console.
#
# An ubuntu:24.04 image with Node 24, Bun 1.3.14 and Playwright's system dependencies is built once (tag
# shem-console-linux). Each run mounts code/ read-only, copies the files git has or would add into the container, builds
# Shem, installs the console's dependencies and browsers, and runs `npm test` (or `npm run properties`). The
# container is named for this shell's PID and removed when it ends; --keep leaves it for a look inside.
# The engine's architecture is the host's (arm64 on Apple silicon: ubuntu-24.04-arm's).
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
code=$(cd "$here/.." && pwd)
script=${1:-test}
keep=${2:-}
name="shem-console-linux-$$"

docker build -q -t shem-console-linux - <<'EOF' >/dev/null
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git unzip xz-utils procps rsync \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://nodejs.org/dist/v24.11.1/node-v24.11.1-linux-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/').tar.xz \
    | tar -xJ -C /usr/local --strip-components=1
RUN curl -fsSL https://bun.sh/install | bash -s bun-v1.3.14 && ln -s /root/.bun/bin/bun /usr/local/bin/bun
RUN npx -y playwright@1.66.1 install-deps chromium firefox webkit
EOF

# (the files git has or would add, committed or not: no node_modules, no lock or scratch file of a run on this host)
files=$(mktemp)
(cd "$code" && git ls-files --cached --others --exclude-standard -- . ':!tool-composition') > "$files"
rm_container() { [ "$keep" = "--keep" ] || docker rm -f "$name" >/dev/null 2>&1 || true; rm -f "$files"; }
trap rm_container EXIT INT TERM
# (the console's mocks sit beside code/ in this repository, never in jdegoes/shem: mounted where the frames tests find
# them, /console/mocks, so the mock's flows are checked here as on macOS; ticket 340)
mocks=""
[ -d "$code/../console/mocks" ] && mocks="-v $(cd "$code/../console/mocks" && pwd):/console/mocks:ro"
# shellcheck disable=SC2086
docker run --name "$name" -v "$code:/src:ro" -v "$files:/files:ro" $mocks -v shem-console-linux-npm:/root/.npm -v shem-console-linux-pw:/root/.cache/ms-playwright \
  shem-console-linux sh -c "
    set -e
    rsync -a --files-from=/files /src/ /work/
    # (a repository of the copy, as CI's checkout of jdegoes/shem is: the conflict-marker gate greps the tracked tree)
    cd /work && git init -q && git add -A
    cd /work/shem && npm ci --silent && npm run build >/dev/null
    cd /work/shem-console && npm ci --silent && npx playwright install chromium firefox webkit >/dev/null
    # (properties' full integration runs the cost notice on a Miniflare through shem-cloudflare: ticket 200)
    if [ '$script' = properties ]; then (cd /work/shem-cloudflare && npm ci --silent) && npm run properties; else npm test; fi
  "
