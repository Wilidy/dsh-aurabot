import { DynamicSchemas } from '../context/dynamic-schema.ts'
import { applicationServices, linkServices } from '../context/application.ts'
import { Context } from '../context/runtime.ts'
import type { ServiceRegistry } from '../../service/registry.ts'
import type { groupState } from './groups.ts'
import type { trackDependencies } from './dependencies.ts'

type Groups = ReturnType<typeof groupState>
type Watch = (services: ReturnType<typeof applicationServices>, owns: (key: string) => boolean) =>
  ReturnType<typeof trackDependencies>

export function serviceScopes(
  root: Context,
  registry: ServiceRegistry,
  state: () => Groups,
  watch: Watch,
  report: (error: unknown) => void,
) {
  const path = (key: string) => state().placement.get(key)?.ancestors ?? []
  const bind = (id: string, context: Context, services: ServiceRegistry) => {
    const unlink = linkServices(context, services)
    const available = applicationServices(context)
    const dependencies = watch(available, key => (path(key).at(-1) ?? '') === id)
    return { context, services, available, dependencies, unlink }
  }
  const main = bind('', root, registry)
  type Scope = ReturnType<typeof bind>
  const children = new Map<string, Scope & { parent: Scope }>()
  function get(key: string) {
    let scope = main
    for (const id of path(key)) {
      let child = children.get(id)
      if (!child) {
        const context = new Context()
        context.dynamicSchemas = new DynamicSchemas(scope.context.dynamicSchemas)
        void context.start().catch(report)
        child = { ...bind(id, context, scope.services.child()), parent: scope }
        children.set(id, child)
      }
      scope = child
    }
    return scope
  }
  function release(id: string) {
    const scope = children.get(id)!
    children.delete(id)
    scope.dependencies.off()
    scope.unlink()
    scope.services.detach()
    void scope.context.stop().catch(report)
  }
  function prune() {
    const { placement, blocked } = state()
    const parents = new Map<string, string>()
    for (const [key, row] of placement) {
      if (blocked.has(key)) continue
      let parent = ''
      for (const id of row.ancestors) {
        parents.set(id, parent)
        parent = id
      }
    }
    const expired = new Set<string>()
    for (const [id, scope] of children) {
      const parent = parents.get(id)
      if (parent === undefined || expired.has(parent) || (parent ? children.get(parent) : main) !== scope.parent)
        expired.add(id)
    }
    for (const id of [...expired].reverse()) release(id)
  }
  function dispose() {
    main.dependencies.off()
    for (const id of [...children.keys()].reverse()) release(id)
    main.unlink()
  }
  return { get, prune, dispose }
}
