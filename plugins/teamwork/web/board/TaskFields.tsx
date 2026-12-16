import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { Task } from '../../contracts/index.js'
import { teamworkRequest } from '../api.js'

const choices = z.array(z.object({ id: z.string().min(1), name: z.string() }))

export function readDraft(form: HTMLFormElement) {
  const data = new FormData(form)
  const text = (key: string) => String(data.get(key) ?? '').trim()
  const draft = {
    title: text('title'),
    brief: text('brief'),
    coordinator_id: text('coordinator'),
    acceptance: text('acceptance')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  }
  return draft.title && draft.coordinator_id && draft.acceptance.length ? draft : null
}

export function TaskFields({ task }: { task?: Task }) {
  const [items, setItems] = useState<z.infer<typeof choices>>([])
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: manual list refresh
  useEffect(() => {
    const controller = new AbortController()
    teamworkRequest('/coordinators', choices, undefined, controller.signal).then(
      (rows) => {
        if (controller.signal.aborted) return
        setItems(rows)
        setError(rows.length ? '' : '请先启动已配置 Teamwork 的静态工作区')
      },
      () => {
        if (!controller.signal.aborted) setError('无法加载协调员')
      },
    )
    return () => controller.abort()
  }, [revision])
  return (
    <>
      <label>
        标题
        <input name="title" required defaultValue={task?.title} />
      </label>
      <label>
        协调员
        <select
          key={items.map((x) => x.id).join(',')}
          name="coordinator"
          required
          defaultValue={
            items.some((i) => i.id === task?.coordinator_id) ? task?.coordinator_id : ''
          }
        >
          <option value="">选择运行中的工作区</option>
          {items.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} · {w.id}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={() => setRevision((r) => r + 1)}>
        刷新工作区
      </button>
      {error && <p role="alert">{error}</p>}
      <label>
        说明
        <textarea name="brief" defaultValue={task?.brief} />
      </label>
      <label>
        验收条件
        <textarea
          name="acceptance"
          required
          placeholder="每行一项"
          defaultValue={task?.acceptance.join('\n')}
        />
      </label>
    </>
  )
}
