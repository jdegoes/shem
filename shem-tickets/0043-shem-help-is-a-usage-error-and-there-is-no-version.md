---
id: 43
title: "shem --help is a usage error, and there is no --version"
state: open
kind: bug
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
---

## Problem

`shem` and `shem --help` print the usage to stderr and exit 2, so asking for
help counts as a mistake. `shem --version` is not recognized.

## Expected

`shem -h`, `shem --help` and `shem run --help` print the usage to stdout and
exit 0; `shem --version` prints the package's version and exits 0. A real
mistake still prints the usage to stderr and exits 2.

## Plan

Parse the flags in `Cli.main` before the positional arguments; read the version
from the package.

## Done when

- Tests for each flag's output stream and exit code.
- The guide shows `--help`.
