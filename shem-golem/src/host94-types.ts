// Adversarial compile-time checks, pass 94 (type-only; never run, and not
// bundled): holes an adversarial read found. Each expected error names a
// wrong program that compiles while its hole is open; each plain line marked
// "rejected" is a correct program the types refuse while its hole is open.
import { host, cleanupFromEnv } from "./shem-golem.js"
import { desk, price } from "./app.js"

// G-94a. `host`'s `http` check (`Http.ValidMountPath<H>`, decision 276) is not
//        distributive over a union: `StartsWithSlash<"/a" | "b">` is `boolean`,
//        not `false`, so a union with a path Golem refuses compiles, and
//        `host` throws when the component loads with that path.
declare const mounts: "/shem" | "shem"
export const typeOnly94a = () => {
  // fine: every path of the union is one Golem accepts
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: Math.random() > 0.5 ? "/shem" : "/api" })
  // @ts-expect-error G-94a one path of the union, "shem", does not start with "/" (Golem's Http.mount refuses it)
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: mounts })
}

// G-94b. `Http.ValidMountPath` is the check for an agent's mount, where
//        `{var}` segments bind constructor parameters; `host` mounts an
//        HTTP router (`HttpRouter.define`), which takes only literal
//        segments and throws `HttpRouterError("router-mount")` for any
//        other. So a variable segment compiles and the component fails
//        when it loads.
export const typeOnly94b = () => {
  // @ts-expect-error G-94b a router's mount takes no "{tenant}" variable segment (HttpRouter.define throws "router-mount")
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: "/shem/{tenant}" })
  // @ts-expect-error G-94b ... nor a system variable such as "{agent-type}"
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: "/{agent-type}" })
}

// G-94c. A helper generic over the path is a documented limit (decision
//        277): `host` is called as a statement, so the check can only be
//        on the argument. Such a helper takes a `string`, checked when the
//        component loads.
export const typeOnly94c = () => {
  // fine: a helper serving at a caller's path, typed `string`
  const at = (path: string) => host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: path })
  return at
}
