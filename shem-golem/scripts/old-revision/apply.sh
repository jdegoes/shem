#!/usr/bin/env bash
# Rewrite this app's sources to the earlier revision's (the provider before tickets 20 and 26, scripts/old-revision):
# its provider, and its permission cards (5f4810b's: the current ones, from the golem.yaml given, without what tickets
# 20, 24 and 26 added: self-view, an inbox's `finish`, the reaper's `reap`, the settler's `settle` and the waker's
# `wake`, and the pool inboxes' `finishCall` and `pushCall`, and the inboxes' `pushAll`, `pushCallAll` and `waitRoom`,
# the stream bound's), and with no card for the helper types the earlier revision does not export (the creator and the
# sender, decision 462's Golem work: Golem refuses a manifest that declares an agent no component exports). Run in the
# app's directory: test.sh's old-revision phase, and scripts/parallel.mjs, which builds
# the earlier revision once in a copy of its own.
#   bash scripts/old-revision/apply.sh <the current golem.yaml>
set -euo pipefail
current=${1:?usage: apply.sh <the current golem.yaml>}
sed '1,2d' scripts/old-revision/shem-golem.ts > src/shem-golem.ts
grep -v -e 'agent(?agent) @ ?agent : view' -e 'Inbox(\*)) @ ?agent : invoke : finish' -e 'Inbox(\*)) @ ?agent : invoke : pushCall' -e 'Inbox(\*)) @ ?agent : invoke : waitRoom' -e 'Inbox(\*)) @ ?agent : invoke : pushAll' -e 'Inbox(\*)) @ ?agent : invoke : pushCallAll' -e 'Reaper(\*)) @ ?agent : invoke : reap' -e 'Settler(\*)) @ ?agent : invoke : settle' -e 'Waker(\*)) @ ?agent : invoke : wake' "$current" \
  | awk '/^  Shem(Other)?(Creator|Sender):$/ { skip = 1; next } skip && /^  [^ ]/ { skip = 0 } skip && /^[^ ]/ { skip = 0 } !skip' > golem.yaml
