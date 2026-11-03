import type { MiddlewareHandler } from "hono"

import { runtimeContext } from "./runtime-context"
import { runtimeManager } from "./runtime-manager"

export const runtimeMiddleware: MiddlewareHandler = async (_c, next) => {
  const activeContext = await runtimeManager.ensureActiveContext()
  await runtimeContext.run(activeContext, async () => {
    await next()
  })
}
