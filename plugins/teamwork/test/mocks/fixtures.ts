import {
  type Resource,
  ResourceSchema,
  type Run,
  RunSchema,
  type Task,
  type TaskDetail,
  TaskDetailSchema,
  TaskSchema,
  type WorkItem,
  WorkItemSchema,
} from '../../contracts/index.js'

export const epoch = '2026-01-01T00:00:00.000Z'
export function taskFixture(patch: Partial<Task> = {}): Task {
  return TaskSchema.parse({
    id: 'task-1',
    owner_id: 'owner-1',
    title: 'Example task',
    brief: '',
    acceptance: ['Deliver evidence'],
    priority: 'normal',
    coordinator_id: 'workspace-1',
    status: 'backlog',
    version: 0,
    control_intent: 'none',
    dispatch_epoch: 0,
    blocked_reason: null,
    workflow_snapshot: null,
    result_run_id: null,
    next_run_at: null,
    resources: { total: 0, ready: 0, uncertain: 0, failed: 0, readonly: 0 },
    created_at: epoch,
    updated_at: epoch,
    started_at: null,
    ended_at: null,
    ...patch,
  })
}
export function runFixture(patch: Partial<Run> = {}): Run {
  return RunSchema.parse({
    id: 'run-1',
    task_id: 'task-1',
    work_item_id: null,
    attempt: 1,
    kind: 'coordinator',
    dispatch_key: 'dispatch-1',
    dispatch_epoch: 0,
    execution_id: null,
    session_id: null,
    status: 'queued',
    applied_exec_seq: 0,
    result: null,
    pending_resolution: null,
    outcome_applied_at: null,
    failure: null,
    next_retry_at: null,
    created_at: epoch,
    started_at: null,
    ended_at: null,
    last_event_at: null,
    ...patch,
  })
}
export function workItemFixture(patch: Partial<WorkItem> = {}): WorkItem {
  return WorkItemSchema.parse({
    id: 'item-1',
    task_id: 'task-1',
    assignee_id: 'member-1',
    title: 'Example item',
    criteria: ['Evidence'],
    required: true,
    status: 'ready',
    version: 0,
    dependency_ids: [],
    result_run_id: null,
    submission: null,
    blocked_reason: null,
    rework_reason: null,
    created_at: epoch,
    updated_at: epoch,
    ...patch,
  })
}
export function resourceFixture(patch: Partial<Resource> = {}): Resource {
  return ResourceSchema.parse({
    id: 'resource-1',
    version: 0,
    task_id: 'task-1',
    workspace_id: null,
    type: 'share',
    external_id: null,
    state: 'pending',
    operation: null,
    op_id: null,
    op_attempt: 0,
    lease_until: null,
    observed_mode: 'unknown',
    observed_at: null,
    replaced_by: null,
    evidence: null,
    error: null,
    created_at: epoch,
    updated_at: epoch,
    ...patch,
  })
}
export function detailFixture(task = taskFixture(), patch: Partial<TaskDetail> = {}): TaskDetail {
  return TaskDetailSchema.parse({
    task,
    progress: {
      planning_frozen: false,
      required_total: 0,
      required_accepted: 0,
      submitted: 0,
      unmet_dependencies: 0,
      running_agents: 0,
      latest_progress: null,
    },
    allowed_commands: [],
    badges: [],
    current_member_ids: [],
    current_submission: null,
    serverTime: epoch,
    snapshotVersion: '0',
    ...patch,
  })
}
