// The part of Golem's invocation context host interface (`golem:api/context@1.5.0`, as effect-golem's
// golem-types declare it) that `outsideKey` reads: an invocation's attributes, inherited from its caller's.
declare module "golem:api/context@1.5.0" {
  export function currentContext(): InvocationContext
  export class InvocationContext {
    getAttributes(inherited: boolean): Array<{ key: string; value: { tag: "string"; val: string } }>
  }
}
// And the one call of Golem's host interface (`golem:api/host@1.5.0`) `freshKey` makes: an idempotency key, persisted
// and committed as it is generated, so a replay reads the one the run drew.
declare module "golem:api/host@1.5.0" {
  export function generateIdempotencyKey(): { highBits: bigint; lowBits: bigint }
}
