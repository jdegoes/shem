---
title: Values and Schemas
description: How Shem carries every value as its Schema's JSON, checks that it round-trips exactly, and what JSON cannot express.
---

Every value in Shem has a Schema, and every value Shem writes, to the wire,
the store, HTTP or a tool's answer, goes as that Schema's JSON. Shem reads
each one back and compares it with the value written, so a value either
crosses exactly or is refused.

```ts
const Order = Fn.define("order", {
  argument: Schema.Struct({ item: Schema.String, at: Schema.Date }),
  result: Schema.Number
})
// the Date travels as its Schema's JSON and arrives as a Date
```

## What has a Schema

Arguments, results, errors, elements, constructor arguments, actor state,
and actor ids all have Schemas. So do invocation handles kept in state:
take theirs from the definition, with
`Fn.incomingSchema(Approver.methods.approve)` for a handle the callee
holds, or `Fn.outgoingSchema(d)` for one a caller holds.

A Schema must decode and encode without services, because values cross the
wire, the store and the log synchronously. Annotate a Schema as
`Schema.Codec<T, E>`, not `Schema.Schema<T>`, which says nothing of its
services and is refused.

## The round trip

When Shem writes a value it reads the JSON back and compares the two by
kind:

| Kind | Compared by |
| --- | --- |
| objects | prototype and own keys |
| arrays | elements |
| `Date` | its time |
| `Map`, `Set` | entries |
| Effect's values | `Equal` |

A value its Schema cannot carry dies as a defect, **`JsonRoundTripError`**,
naming where in the value it differs. It is never written garbled. For
example, a `Date` given where the Schema is `Schema.String` is refused,
because the string takes the Date's JSON and reads back as a string.

A Schema whose JSON is trivially exact, with no union, declaration or
encoding anywhere in it, is not checked.

## Unions of objects

A union of object members (structs, records, classes) tries each member
exactly first, so a value keeps its keys and its class. A `Date`, `Option`
or other instance beside a struct keeps its class.

`define` refuses a union where two members could take the same JSON object
and one decodes to something else, such as a class beside a struct of its
fields. Add a `_tag` to tell them apart.

## Null and undefined

JSON has one `null`. Where a Schema's values include both null and
undefined (or void), Shem sends undefined as absence where it can: no
body, an argument left out, a key left out. Elsewhere it sends
`{"$undefined":true}`. `define` refuses a part whose values could also be
that object.

## Limits

:::caution[What JSON cannot carry]

- `-0` arrives as `0`, because JSON text writes it so.
- An undefined key arrives as one left out.
- A key a struct declares nowhere is dropped, as Effect's structs drop it.
- A brand (`Schema.brand`) is TypeScript's alone: a part branded at its top
  is read as its type reads, but a brand inside a part is ignored.
- A declaration inside a JSON string, such as
  `Schema.fromJsonString(Schema.Struct({ at: Schema.Date }))`, is refused,
  because it never reads back as an instance.

:::

A `Date` from another realm, which Effect does not take for a `Date`, is
refused with `JsonRoundTripError` too.

## Values and tools

A tool's parameters are what models and MCP clients send: JSON, as an
object. An argument whose JSON is not an object (a string, a union, an
array) is wrapped as `{ value }`. Give a tool an argument whose JSON and
type agree, or wrap it in a struct. See [Tools](/docs/guides/tools/).

## See also

- [Definitions](/docs/concepts/definitions/) declare the Schemas.
- [Durability](/docs/guides/durability/) stores them.
