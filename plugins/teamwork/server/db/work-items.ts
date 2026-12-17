import * as C from '../../contracts/index.js'
import { fail } from '../authz.js'
import { insert, one, page, update } from './sql.js'

/** The caller holds the task lock while reading and writing this graph. */
export function validateWorkItemGraph(
  items: ReadonlyMap<string, Pick<C.WorkItem, 'dependency_ids'>>,
): void {
  const remaining = new Map<string, number>()
  const consumers = new Map<string, string[]>()
  for (const [id, item] of items) {
    const dependencies = new Set(item.dependency_ids)
    if (dependencies.size !== item.dependency_ids.length || dependencies.has(id)) {
      fail('invalid_input', 'Work item dependencies must be unique and exclude the item itself')
    }
    remaining.set(id, dependencies.size)
    for (const dependency of dependencies) {
      if (!items.has(dependency)) fail('invalid_input', 'Dependency does not belong to this task')
      const users = consumers.get(dependency)
      if (users) users.push(id)
      else consumers.set(dependency, [id])
    }
  }
  const ready = [...remaining].filter(([, count]) => count === 0).map(([id]) => id)
  for (let index = 0; index < ready.length; index++) {
    for (const consumer of consumers.get(ready[index]) ?? []) {
      const count = remaining.get(consumer)! - 1
      remaining.set(consumer, count)
      if (count === 0) ready.push(consumer)
    }
  }
  if (ready.length !== items.size) fail('invalid_input', 'Work item dependencies contain a cycle')
}
export const workItems = {
  getWorkItem: (tx: C.Tx, id: string) => one(tx, 'work_items', C.WorkItemSchema, 'id=$1', [id]),
  async insertWorkItem(tx: C.Tx, item: C.WorkItem) {
    await insert(tx, 'work_items', C.WorkItemSchema.parse(item))
  },
  async saveWorkItem(tx: C.Tx, item: C.WorkItem, version: number) {
    const row = C.WorkItemSchema.parse(item)
    if (row.version !== version + 1) return false
    return update(
      tx,
      'work_items',
      row,
      ['id', 'task_id', 'created_at'],
      (n) => `id=$${n + 1} AND task_id=$${n + 2} AND version=$${n + 3}`,
      [row.id, row.task_id, version],
    )
  },
  workItems: (tx: C.Tx, task: string, query: C.PageQuery) =>
    page(tx, 'work_items', C.WorkItemSchema, 'task_id=$1', [task], query),
}
