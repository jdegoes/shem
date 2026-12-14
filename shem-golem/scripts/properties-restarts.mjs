// Property suite: delivery on Golem across restarts (adversarial pass 108): properties-delivery.mjs's restart
// part, which crashes (`golem agent simulate-crash`) or interrupts and resumes (`golem agent interrupt`/`resume`) the
// sender, receiver, callee or caller agent mid-run; each send then applies at least once, none lost, in any order.
// It targets the same deployed copy of the app (see the top of properties-delivery.mjs):
//   npm run properties:restarts   (a server of its own, the copy deployed there: properties-delivery.mjs)
process.env.SHEM_GOLEM_ORDERING_PART = "restart"
await import("./properties-delivery.mjs")
