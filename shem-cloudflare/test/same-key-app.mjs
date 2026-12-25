// Ticket 126's actor's definition (decision 714), for a client of the Worker test/same-key.mjs builds: as
// code/shem/test/same-key-app.ts defines it (its implementation is in the Worker's source there).
import { Schema } from "effect"
import { Actor } from "shem"

export const SameKey = Actor.define("samekey", {
  make: { id: Schema.String },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    watch: { emits: Schema.Number, result: Schema.Number },
    release: { result: Schema.Number },
    get: { result: Schema.Number }
  }
})
