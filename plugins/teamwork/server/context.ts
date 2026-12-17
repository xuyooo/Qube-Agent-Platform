import { createHash } from 'node:crypto'
import * as C from '../contracts/index.js'
import { agentTask, fail } from './authz.js'
import type { ContextBuilder, InitialContextBuilder, McpSessionContext, Repos } from './ports.js'
import { resourceRoot, resourceRunPath } from './resources/storage.js'
import { allPages } from './state-machine.js'
import { renderWorkflow } from './templates.js'

export type ListAssignees = (tx: C.Tx, task: C.Task) => Promise<{ id: string; name: string }[]>

async function render(
  repos: Repos,
  tx: C.Tx,
  task: C.Task,
  run: C.Run,
  listAssignees?: ListAssignees,
): Promise<C.Context> {
  if (!task.workflow_snapshot) fail('invalid_transition', 'Task has no frozen workflow')
  const item = run.work_item_id ? await repos.getWorkItem(tx, run.work_item_id) : null
  if (run.kind === 'member' && (!item || item.task_id !== task.id || item.status !== 'running'))
    fail('invalid_transition', 'Work item is not assigned to the current run')
  const workspace = item?.assignee_id ?? task.coordinator_id
  const resources = (await repos.resources(tx, task.id)).filter(
    (r) => !r.replaced_by && r.state !== 'orphan' && r.workspace_id === workspace,
  )
  if (
    resources.length !== 1 ||
    resources[0].workspace_id !== workspace ||
    resources[0].type !== 'mount' ||
    !resources[0].external_id ||
    resources[0].state !== 'ready' ||
    resources[0].observed_mode !== 'read_write'
  )
    fail('invalid_transition', 'Prepared workspace resource is required')
  const work_items = (await allPages((q) => repos.workItems(tx, task.id, q))).filter(
    (other) => !item || other.id === item.id || item.dependency_ids.includes(other.id),
  )
  const inputs = run.kind === 'coordinator' ? await repos.pendingInputs(tx, task.id) : []
  const files = await allPages((q) => repos.artifacts(tx, task.id, q))
  const submitted = new Set(
    work_items
      .filter(
        (i) => i.id !== item?.id && (i.status === 'done' || (!item && i.status === 'submitted')),
      )
      .flatMap((i) => i.submission?.artifact_ids ?? []),
  )
  const available_artifacts = files.filter((a) => submitted.has(a.id))
  const artifacts = files.filter((a) => a.run_id === run.id && a.work_item_id === run.work_item_id)
  const root = resourceRoot(task.owner_id, task.id)
  const output_path = resourceRunPath(root, run.id)
  const resource = resources[0]
  const operation = {
    owner_id: task.owner_id,
    task_id: task.id,
    resource_id: resource.id,
    workspace_id: resource.workspace_id,
    external_id: resource.external_id,
    path: root,
  }
  const member_workspaces =
    run.kind === 'coordinator' && listAssignees ? await listAssignees(tx, task) : []
  const prompt = renderWorkflow(task, run.kind, {
    member_workspaces,
    task: {
      id: task.id,
      title: task.title,
      brief: task.brief,
      acceptance: task.acceptance,
      version: task.version,
    },
    run,
    work_items,
    inputs: inputs.map((i) => ({ id: i.id, text: i.text })),
    output_path,
    input_path: root,
    artifacts,
    available_artifacts,
    manifest_resource: operation,
    manifest_protocol:
      'UTF-8 JSON without whitespace: ["teamwork-artifacts-v1",[owner_id,task_id,resource_id,workspace_id,external_id,path],[run_id,submitted_at,summary,criteria_evidence.map(e=>[e.criterion,e.evidence])],artifacts sorted by ASCII path mapped to [id,task_id,run_id,work_item_id,path,checksum,size_bytes,media_type,created_at]]. Digest is sha256:<lowercase hex>. Seal op_id/attempt are excluded.',
  })
  return C.ContextSchema.parse({
    task,
    run,
    resources,
    work_items,
    prompt,
    input_ids: inputs.map((i) => i.id),
    output_path,
  })
}

export function createInitialContextBuilder({
  repos,
  ownerId,
  listAssignees,
}: {
  repos: Repos
  ownerId: string
  listAssignees?: ListAssignees
}): InitialContextBuilder {
  return {
    async buildInitial(raw) {
      const input = C.InitialContextInputSchema.parse(raw)
      return repos.withTx(async (tx) => {
        const settings = await repos.getSettings(tx, true)
        const task = await repos.getTask(tx, input.task_id, ownerId, true)
        const run = await repos.getRun(tx, input.run_id)
        if (!task || !run || run.task_id !== task.id) fail('not_found', 'Task run not found')
        const history = await allPages((q) => repos.runs(tx, task.id, q))
        if (
          settings.lifecycle === 'disabled' ||
          !['ready', 'in_progress', 'blocked'].includes(task.status) ||
          task.control_intent !== 'none' ||
          run.status !== 'queued' ||
          run.dispatch_epoch !== task.dispatch_epoch ||
          run.pending_resolution ||
          history.some(
            (r) =>
              r.id !== run.id && r.work_item_id === run.work_item_id && r.attempt >= run.attempt,
          )
        )
          fail('invalid_transition', 'Run is not eligible for initial context')
        return render(repos, tx, task, run, listAssignees)
      })
    },
  }
}

export function createContextBuilder({
  repos,
  context,
  listAssignees,
}: {
  repos: Repos
  context: McpSessionContext
  listAssignees?: ListAssignees
}): ContextBuilder {
  return {
    async build(raw) {
      const input = C.ContextInputSchema.parse(raw)
      return repos.withTx(async (tx) => {
        const state = await agentTask(repos, tx, context, input.run_ref, 'either')
        if (input.actor.kind !== 'agent' || input.actor.id !== state.actor.id || state.submitted)
          fail('invalid_transition', 'Context is not for the current agent turn')
        return render(repos, tx, state.task, state.run, listAssignees)
      })
    },
  }
}

/** Metadata digest only. Trusted byte verification remains T3/A1's responsibility. */
export function submissionDigest(
  operation: Parameters<typeof C.afsArtifactManifest>[0]['operation'],
  submission: C.Submission,
  artifacts: C.Artifact[],
): string {
  return `sha256:${createHash('sha256').update(C.afsArtifactManifest({ operation, submission, artifacts })).digest('hex')}`
}
