import { beforeEach, expect, it } from 'vitest'
import { epoch, runFixture, taskFixture } from '../mocks/fixtures.js'
import { principal, setup } from './support.js'

let h: ReturnType<typeof setup>
const input = {
  request_id: 'answer-1',
  expected_version: 0,
  run_id: 'run-1',
  session_id: 'session-1',
  answers: { answer: 'Yes' },
}
beforeEach(async () => {
  h = setup()
  const request = {
    dispatch_key: 'dispatch-1',
    expected_runtime_instance_id: h.execution.instanceId,
    workspace_id: 'workspace-1',
    session_id: 'session-1',
    prompt: 'Work',
    caller: { actor_id: 'owner-1', service_id: 'teamwork' },
    owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
  }
  const prepared = await h.execution.prepare(request)
  const fact = await h.execution.dispatch({
    ...request,
    execution_id: prepared.id,
  })
  h.execution.ask(fact.id, 'question-1')
  await h.repos.withTx(async (tx) => {
    await h.repos.insertTask(tx, taskFixture({ status: 'in_progress' }))
    await h.repos.insertRun(
      tx,
      runFixture({
        status: 'waiting_input',
        execution_id: fact.id,
        session_id: 'session-1',
      }),
    )
    await h.repos.bindSession(tx, {
      session_id: 'session-1',
      task_id: 'task-1',
      current_run_id: 'run-1',
      workspace_id: 'workspace-1',
      role: 'coordinator',
      work_item_id: null,
      created_at: epoch,
    })
  })
})
it('answers original question through Core, with durable replay and no local execution projection', async () => {
  const response = await h.service.respond(principal, 'task-1', 'question-1', input)
  expect(await h.service.respond(principal, 'task-1', 'question-1', input)).toEqual(response)
  expect(await h.repos.withTx((tx) => h.repos.getRun(tx, 'run-1'))).toMatchObject({
    status: 'waiting_input',
    applied_exec_seq: 0,
  })
  expect(h.memory!.committedJobs()).toEqual([])
})
it('Core rejects a question belonging to another turn', async () => {
  await expect(
    h.service.respond(principal, 'task-1', 'wrong-question', input),
  ).rejects.toMatchObject({ status: 409 })
})
it('task/session/run binding mismatch is rejected before responding', async () => {
  await expect(
    h.service.respond(principal, 'task-1', 'question-1', {
      ...input,
      session_id: 'other-session',
    }),
  ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
})
it('changed answers cannot replay a response ID', async () => {
  await h.service.respond(principal, 'task-1', 'question-1', input)
  await expect(
    h.service.respond(principal, 'task-1', 'question-1', {
      ...input,
      answers: { answer: 'No' },
    }),
  ).rejects.toMatchObject({ body: { code: 'idempotency_conflict' } })
})
it('lost ACK resumes durable reservation even after the same run advances', async () => {
  const respond = h.execution.respond.bind(h.execution)
  let first = true
  h.execution.respond = async (value) => {
    const fact = await respond(value)
    if (first) {
      first = false
      await h.repos.withTx(async (tx) => {
        const run = (await h.repos.getRun(tx, 'run-1'))!
        await h.repos.saveRun(tx, { ...run, status: 'running', applied_exec_seq: 1 }, 0)
      })
      throw new Error('lost ACK')
    }
    return fact
  }
  await expect(h.service.respond(principal, 'task-1', 'question-1', input)).rejects.toThrow(
    'lost ACK',
  )
  const response = await h.service.respond(principal, 'task-1', 'question-1', input)
  expect(response.status).toBe('applied')
})
it('rechecks cancellation while external response is in flight', async () => {
  const respond = h.execution.respond.bind(h.execution)
  h.execution.respond = async (value) => {
    await h.service.commands(principal, 'task-1', {
      command: 'cancel',
      expected_version: 0,
      request_id: 'cancel',
    })
    return respond(value)
  }
  await expect(h.service.respond(principal, 'task-1', 'question-1', input)).rejects.toMatchObject({
    body: { code: 'version_conflict' },
  })
  expect((await h.service.get(principal, 'task-1')).task.control_intent).toBe('cancel')
})
