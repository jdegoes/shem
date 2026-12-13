#!/bin/bash
# Copy the worktree's app to app6 and deploy it to g2; with "nofix", the sweep and check judge as of when they run.
set -e
bash <scratch>/mkapp6.sh >/dev/null
cd <scratch>/app6
if [ "$1" = nofix ]; then
  sed -i '' 's/asOf = Math.min(at, now)/asOf = now/; s/asOf = Math.min(now, x.lookDue ?? now)/asOf = now/' src/shem-golem.ts
fi
grep -c 'asOf = Math.min' src/shem-golem.ts || true
export SHEM_GOLEM_API_URL=http://localhost:19881
golem build -A <scratch>/app6/golem.yaml -E g2 --force-build -Y > ../build-g2.log 2>&1
node scripts/deploy.mjs -A <scratch>/app6/golem.yaml -E g2 > ../deploy-g2.log 2>&1
tail -1 ../deploy-g2.log
