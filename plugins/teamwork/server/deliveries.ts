import { createHash } from 'node:crypto'
import { z } from 'zod'
import * as C from '../contracts/index.js'
import { type Principal, agentTask, fail, ownedTask } from './authz.js'
import type { AfsPort, McpSessionContext, Repos } from './ports.js'
import { resourceRunPath, same, scope } from './resources/storage.js'
import { allPages } from './state-machine.js'

const snapshot = z.object({ input: C.AfsArtifactVerificationInputSchema, snapshot_id: C.IdSchema })
export const readFileInput = z.strictObject({
  run_ref: C.RunRefSchema,
  artifact_id: C.IdSchema,
  offset: z.number().int().nonnegative().default(0),
})

export function createDeliveries(repos: Repos, afs: AfsPort) {
  async function locate(tx: C.Tx, task: C.Task, id: string, reader?: { item: C.WorkItem | null }) {
    const missing = () => fail('not_found', 'Verified artifact unavailable')
    const file = (await allPages((q) => repos.artifacts(tx, task.id, q))).find((a) => a.id === id)
    if (!file) return missing()
    const run = await repos.getRun(tx, file.run_id)
    if (
      !run ||
      run.task_id !== task.id ||
      run.status !== 'succeeded' ||
      run.work_item_id !== file.work_item_id ||
      !run.result?.artifact_ids.includes(id)
    )
      return missing()
    let workspace = task.coordinator_id
    if (file.work_item_id) {
      const item = await repos.getWorkItem(tx, file.work_item_id)
      if (
        !item ||
        item.task_id !== task.id ||
        item.result_run_id !== run.id ||
        !['submitted', 'done'].includes(item.status) ||
        !same(item.submission, run.result)
      )
        return missing()
      if (reader?.item && (item.status !== 'done' || !reader.item.dependency_ids.includes(item.id)))
        return missing()
      workspace = item.assignee_id
    } else if (
      reader ||
      task.result_run_id !== run.id ||
      !['in_review', 'done'].includes(task.status)
    )
      return missing()
    const mount = (await repos.resources(tx, task.id)).find(
      (r) => r.workspace_id === workspace && !r.replaced_by && r.state !== 'orphan',
    )
    if (!mount) return missing()
    const receipt = await repos.getCommand(tx, scope(mount.id), `delivery:${run.id}`)
    const link = z.object({ op_id: C.IdSchema }).safeParse(receipt?.response)
    if (!link.success || receipt?.status !== 'accepted') return missing()
    const record = await repos.getCommand(tx, scope(mount.id), `snapshot:${link.data.op_id}`)
    const result = snapshot.safeParse(record?.response)
    if (!result.success || record?.status !== 'accepted') return missing()
    const { input, snapshot_id } = result.data
    const op = input.operation
    if (
      op.op_id !== link.data.op_id ||
      op.task_id !== task.id ||
      op.owner_id !== task.owner_id ||
      op.workspace_id !== workspace ||
      op.resource_id !== mount.id ||
      !same(input.submission, run.result) ||
      !same(
        input.artifacts.find((a) => a.id === id),
        file,
      ) ||
      !file.path.startsWith(`${resourceRunPath(op.path, run.id)}/`)
    )
      return missing()
    return { input, snapshot_id, file }
  }
  async function read(ref: Awaited<ReturnType<typeof locate>>, offset: number) {
    if (!afs.readArtifact) fail('unavailable', 'Snapshot reader unavailable')
    if (offset > ref.file.size_bytes) fail('invalid_input', 'Offset out of range')
    const bytes = await afs.readArtifact(ref.input, ref.snapshot_id, ref.file.id, offset)
    if (
      offset + bytes.length > ref.file.size_bytes ||
      (!bytes.length && offset < ref.file.size_bytes)
    )
      fail('unavailable', 'Incomplete snapshot')
    return bytes
  }
  return {
    async forAgent(context: McpSessionContext, raw: unknown) {
      const { run_ref, artifact_id, offset } = readFileInput.parse(raw)
      const ref = await repos.withTx(async (tx) => {
        const state = await agentTask(repos, tx, context, run_ref, 'either')
        if (state.submitted) fail('invalid_transition', 'Turn already submitted')
        return locate(tx, state.task, artifact_id, state)
      })
      const bytes = (await read(ref, offset)).subarray(0, 24 * 1024)
      return {
        artifact: ref.file,
        offset,
        data_base64: Buffer.from(bytes).toString('base64'),
        next_offset: offset + bytes.length < ref.file.size_bytes ? offset + bytes.length : null,
      }
    },
    async download(principal: Principal, taskId: string, id: string) {
      const ref = await repos.withTx(async (tx) =>
        locate(tx, await ownedTask(repos, tx, principal, taskId, false), id),
      )
      const { file } = ref
      let first: Uint8Array | undefined = await read(ref, 0)
      let offset = 0
      const hash = createHash('sha256')
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const bytes = first ?? (await read(ref, offset))
          first = undefined
          hash.update(bytes)
          offset += bytes.length
          if (offset === file.size_bytes && `sha256:${hash.digest('hex')}` !== file.checksum)
            throw new Error('Snapshot checksum mismatch')
          if (bytes.length) controller.enqueue(bytes)
          if (offset === file.size_bytes) controller.close()
        },
      })
      return new Response(stream, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(file.size_bytes),
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.path.split('/').pop()!)}`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        },
      })
    },
  }
}
export type Deliveries = ReturnType<typeof createDeliveries>
