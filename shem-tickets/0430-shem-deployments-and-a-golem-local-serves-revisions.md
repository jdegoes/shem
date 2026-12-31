---
id: 430
title: "`shem deployments` refuses golem-local, yet a golem-local serve keeps revisions"
state: open
kind: bug
area: [provider-golem, docs]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1141]
resolution: null
closed_by: null
---

## Problem

`code/shem/src/shem/cli/deployments.ts` puts `golem-local` in its
`SERVED` list. So `shem deployments golem-local` exits 2 with "has no
deployments to list: it runs where you start it". Ticket 225's agent
ran this on 2026-12-31.

Yet `serve --provider golem-local` deploys the module to a local Golem
server, and that server keeps the deployment's revisions. The guide says
so in `code/shem/src/shem/README.md`, under `--provider`. That deploy
goes into `.shem/local/golem/` as the app `<name>-local`, not into the
project's `golem.yaml`. But `shem deployments golem -L` reads the
project's `golem.yaml`, and with no deployed project it exits 2.

It is unverified whether any command lists the revisions of a
golem-local serve. If none does, the CLI's refusal says something
untrue: the revisions exist, and nothing can show them.

## Expected

Either `shem deployments` lists a golem-local serve's revisions (for
example `shem deployments golem-local`, reading `.shem/local/golem/`),
or the refusal and the guide say why they are not listed.

## Plan

- First, on a throwaway Golem server that shem-golem's harness starts,
  serve a module twice with `--provider golem-local --golem-server
  <url>`. Then check what `shem deployments golem -L` and `shem
  deployments golem-local` print.
- Then fix the command or the wording, whichever the check shows.
- Related: #429 (the HTTP route), whose Golem answer must match.

## Done when

- A test under shem's `npm run properties`, on a throwaway Golem server
  started by the harness, shows the command's answer for a golem-local
  serve with two revisions.
- The guide and the website say what `shem deployments` lists for
  golem-local, per AGENTS.md.

## Log

- 2026-12-31: filed by the console's lead from ticket 225's agent's
  finding (decision 1141).
