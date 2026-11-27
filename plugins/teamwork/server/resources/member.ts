import type { ResourceManager } from '../ports.js'
import { createResourceManager, type ResourceDependencies } from './index.js'

export type WorkspaceResources = (workspaceId: string) => ResourceManager

/** Every workspace owns its managed AFS object. Identical task mount names
 * resolve to disjoint workspace mounts unless the same workspace is reused. */
export function createWorkspaceResources(deps: ResourceDependencies): WorkspaceResources {
  return workspaceId => createResourceManager({ ...deps, workspaceId })
}
