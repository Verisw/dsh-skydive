import path from 'node:path'
import { createSkydiveRuntime, registerCommandRoutes, registerRoutes, registerTools } from './lib/host.js'
import { resolveDshHome } from './lib/state.js'

export const name = 'dsh-skydive'

/**
 * Everything is wired through nested optional injections so the plugin can
 * still load in compositions that omit WebServer or the tools registry.
 */
export const inject = []

export function apply(ctx, _config = {}) {
  const dataDir = path.join(resolveDshHome(), 'skydive')
  const runtime = createSkydiveRuntime({ dataDir, platform: process.platform })

  ctx.inject(['tools'], (scope) => {
    scope.effect(() => registerTools(scope.tools, runtime, ctx.logger), 'dsh-skydive: tools')
  })

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => registerRoutes(scope.webServer, runtime, ctx.logger), 'dsh-skydive: routes')
  })

  ctx.inject(['webServer', 'agents'], (scope) => {
    scope.effect(() => registerCommandRoutes(scope.webServer, runtime, scope.agents, ctx.logger), 'dsh-skydive: command routes')
  })
}
