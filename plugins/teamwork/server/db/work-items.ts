import * as C from '../../contracts/index.js'
import { insert, one, page, update } from './sql.js'

// Basic storage only. M1 owns dependency planning and acceptance rules.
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
