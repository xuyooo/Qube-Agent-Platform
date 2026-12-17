import type { PrepareExecutionInput } from '../../../../internal/types/managed-execution.js'
import type { Run, Task, Tx } from '../../contracts/index.js'
import { type ListAssignees, createInitialContextBuilder } from '../context.js'
import type { AfsPort, Clock, ExecutionPort, LifecycleGuard, QueuePort, Repos } from '../ports.js'
import { createResourceManager } from '../resources/index.js'
import { createWorkspaceResources } from '../resources/member.js'
import { createRunLifecycle } from '../run-lifecycle/index.js'
import { createReconciler } from './index.js'
import { createMemberReconciler } from './members.js'

export interface CoordinatorDependencies {
  repos: Repos
  queue: QueuePort
  clock: Clock
  lifecycle: LifecycleGuard
  execution: ExecutionPort
  afs: AfsPort
  listAssignees?: ListAssignees
  authorizeAssignees?(tx: Tx, task: Task, workspaceIds: readonly string[]): Promise<boolean>
  /** Host resolves authorized runtime identity and optional owned reusable Session.
   * This read must not prepare/dispatch execution or mutate resources. */
  resolveTarget(
    task: Task,
    run: Run,
  ): Promise<Pick<PrepareExecutionInput, 'expected_runtime_instance_id' | 'session_id'>>
}

/** I1a can use this factory directly; no registry, global pool or production mount. */
export function createCoordinatorFactory(deps: CoordinatorDependencies) {
  return (ownerId: string) => {
    const initial = createInitialContextBuilder({
      repos: deps.repos,
      ownerId,
      listAssignees: deps.listAssignees,
    })
    const resources = createResourceManager({ ...deps, ownerId })
    const runs = createRunLifecycle({
      ...deps,
      ownerId,
      async buildInput(task, run) {
        const context = await initial.buildInitial({ task_id: task.id, run_id: run.id })
        const target = await deps.resolveTarget(context.task, context.run)
        return { ...target, prompt: context.prompt, inputIds: context.input_ids }
      },
    })
    const resourcesFor = deps.authorizeAssignees
      ? createWorkspaceResources({ ...deps, ownerId })
      : undefined
    const advanceMembers =
      resourcesFor && deps.authorizeAssignees
        ? createMemberReconciler({
            ...deps,
            ownerId,
            runs,
            resourcesFor,
            authorizeAssignees: deps.authorizeAssignees,
          })
        : undefined
    return {
      runs,
      resources,
      initial,
      reconciler: createReconciler({
        ...deps,
        ownerId,
        runs,
        resources,
        resourcesFor,
        advanceMembers,
      }),
    }
  }
}
