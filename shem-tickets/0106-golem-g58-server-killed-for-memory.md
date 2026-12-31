---
id: 106
title: "Golem: the server grows to about 364 GB and is killed during a deploy (G58, likely G02)"
state: open
kind: bug
area: [provider-golem, deploy, tests]
assignee: unassigned
created: 2026-12-18
updated: 2026-12-31
decisions: [391, 503, 1021]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503): Shem builds no workaround, and this
ticket covers the difference until Golem fixes it.

On 2026-12-18, a local Golem 1.6.5 server running shem-golem's full suite
for about an hour grew to about 364 GB (225 GB resident and 138 GB
compressed) and was killed by macOS for memory pressure. It was in the
middle of a deploy that updates about 2,700 agents. The log stops
mid-request, and every client gets no answer.

The cause is not established. G02, where idle agents hold about 49 MB each
until deleted, is the likely one: 2,700 agents times 49 MB is 132 GB,
before the update loads each one again.

What users see: on Golem, a server holding thousands of agents can run out
of memory during a deploy, with no warning. No other provider has this.

The report, with the jetsam event, the load at the time and the log's
end, is G58 in the Golem bug-report package John takes to the Golem team.

## Plan

No Shem workaround, such as deleting idle agents early or splitting the
deploy to save Golem's memory. If the suite meets it again, the check
that dies names this ticket, and the coordinator rules on how the suite
proceeds.

## Done when

- Golem ships a fix for G02 or G58, or G58's analysis shows the memory is
  Shem's (then this ticket becomes a Shem bug with its own fix).
- shem-golem's full suite runs on one server without the server's memory
  growing past what its agents need.

## Log

- 2026-12-31: seen again in ticket 198's Golem check (decision 1021),
  run 1798694237 on a fresh 1.6.5 server under the 160 GiB budget. It made
  counters through the HTTP router, 24 at a time, toward 10 001 agents.
  After 500 to 1000 counters the server reached 127.9 of 128 GiB usable
  in about 100 s. Ephemeral router invocations then trapped with
  "Component trapped: Out of memory", and the router answered
  `502 {"code":"INTERNAL_AGENT_EXECUTION_FAILED","error":"Raw HTTP upstream
  failed"}`. Evidence: `code/shem-golem/evidence/console-overview/`
  (`run-1798694237.txt.gz`, `server-1798694237.log.gz`,
  `server-oom-lines-1798694237.log.gz`, `rss-1798694237.log.gz`). The
  repro, `SHEM_CONSOLE_GOLEM_OK=1 npm run golem` in `code/shem-console`,
  is added to the bug-report package's G60 report ("Seen again", with
  its evidence in `evidence/G60/console-overview-2026-12-31/`) and noted in G58.
  Ticket 198 is blocked on this.
