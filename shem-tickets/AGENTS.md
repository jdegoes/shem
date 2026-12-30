# Tickets

Shem's tickets: one Markdown file per ticket in this folder, named
`NNNN-short-kebab-title.md`, where `NNNN` is the ticket's number, zero
padded, one more than the highest on main. Numbers are never reused.
A number is reserved only by its file on main: land the file (at least
its title, a scope line and its rank), tickets-only, before work under
it goes on; a reservation anywhere else reserves nothing (decision
917).

## Format

Each ticket starts with YAML front matter:

```yaml
---
id: 12
title: A function's triggerAt is not durable on memory and SQLite
state: open
kind: bug
area: [core, provider-sqlite]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---
```

Fields:

- `id`: the ticket's number, as in its file name.
- `title`: one line, what is wrong or wanted.
- `state`: `open`, `in-progress`, `blocked` or `closed`.
- `kind`: `bug`, `feature`, `docs`, `test` or `chore`.
- `area`: a list from `core`, `harness`, `claude-agent`, `http`,
  `provider-memory`, `provider-sqlite`, `provider-cluster`,
  `provider-cloudflare`, `provider-golem`, `website`, `docs`, `tests`,
  `console` (Shem Console's core, backend, job service and commands),
  `console-web` (its web host) and `console-tui` (its terminal host).
- `assignee`: who works on it (a person, or an agent session's name), or
  `unassigned`.
- `created`, `updated`: `YYYY-MM-DD`; set `updated` on every change.
- `decisions`: numbers of the working repository's decisions it rests
  on, or `[]`.
- `resolution`: `null` until closed; then `fixed`, `documented-limit` (it
  cannot be fixed, and is documented), `duplicate` or `wontfix`.
- `closed_by`: `null`, or the commit that closed it.

The body, after the front matter, has these sections (headings at `##`):

- **Problem**: what happens, where (files, providers), and the evidence.
- **Expected**: what should happen.
- **Plan**: how to fix it (may change as work goes on).
- **Done when**: the checks that close it (tests named, docs updated).
- **Log** (optional): dated notes as work proceeds.

## Workflow

- Open a ticket for any bug found, before or with its fix.
- Set `state: in-progress` and `assignee` when starting; `blocked` with a
  Log line saying on what.
- Close a ticket in the commit that resolves it: `state: closed`,
  `resolution`, and `closed_by` (the commit can name itself only after
  the fact: fill `closed_by` in the next commit, or leave the subject's
  ticket number, `(#12)`, as the link).
- A ticket closed as `documented-limit` names where it is documented.

## Finding tickets

```sh
grep -l '^state: open' code/shem-tickets/[0-9]*.md
grep -l '^state: in-progress' code/shem-tickets/[0-9]*.md
grep -H '^title:' code/shem-tickets/[0-9]*.md
```
