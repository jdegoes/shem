/** An actor whose call never answers, hosted by the other component, whose router runs without SHEM_GOLEM_TRACE: so
 *  router-checks' `router-cancel-untraced` sees that a router not traced ignores the test headers
 *  (`x-shem-test-inject-cancel`): a client cannot inject a cancel into it. */
import { Schema } from "effect"
import { Actor, Method } from "shem"
export const OHang = Actor.define("ohang", { make: { run: Schema.Number }, methods: { hang: { result: Schema.Number }, open: { result: Schema.Number } } })
export const ohang = Actor.implement(OHang)({
  methods: {
    hang: Method.implement(OHang.methods.hang)({}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length)]
  }
})
