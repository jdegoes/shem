---
id: 47
title: "shem run takes arguments only as one JSON word"
state: closed
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

A method's argument must be JSON in one shell word, so quoting is painful
(`'{"text":"hi"}'`), `by=2` fails with `the body is not JSON`, and there is no
way to read an argument from stdin or a file.

## Expected

`-` reads the argument from stdin, `@file.json` from a file (curl's convention),
and, for flat arguments, `key=value` pairs build the object (values parsed as
JSON where they parse, strings otherwise).

## Plan

Parse in `Cli.main`; document precedence and quoting.

## Done when

- Tests for stdin, `@file`, `key=value` and a mix that is refused.
- The guide shows each.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): Arguments take one JSON word, `@file`, `@-`
  or httpie pairs (`=`, `:=`); negative numbers are arguments; CLI4.
