import { useEffect, useRef, useState } from 'react'
import type { BoardQuery, BoardSnapshot, TaskStatus, TeamworkClient } from '../contracts/index.js'

export function useBoard(client: TeamworkClient, filters: BoardQuery) {
  const [board, setBoard] = useState<BoardSnapshot | null>(null)
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'disconnected'>(
    'connecting',
  )
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(true)
  const generation = useRef(0)
  const [revision, setRevision] = useState(0)

  useEffect(
    () =>
      client.subscribe({
        onEvent: () => setRevision((value) => value + 1),
        onConnection: (next) => {
          setConnection(next)
          if (next === 'connected') setRevision((value) => value + 1)
        },
      }),
    [client],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset the previous result when the query changes.
  useEffect(() => {
    setBoard(null)
  }, [client, filters])
  // biome-ignore lint/correctness/useExhaustiveDependencies: The revision invalidates the current query.
  useEffect(() => {
    const request = ++generation.current
    setRefreshing(true)
    client
      .list(filters)
      .then(
        (value) => {
          if (request !== generation.current) return
          setBoard(value)
          setError(null)
        },
        () => {
          if (request === generation.current) setError('无法加载看板')
        },
      )
      .finally(() => {
        if (request === generation.current) setRefreshing(false)
      })
    return () => {
      generation.current++
    }
  }, [client, filters, revision])

  async function loadMore(status: TaskStatus) {
    const cursor = board?.columns[status].next_cursor
    if (!cursor) return
    const current = generation.current
    setRefreshing(true)
    try {
      const result = await client.list({ ...filters, columns: { [status]: { cursor } } })
      if (current !== generation.current) return
      const next = result.columns[status]
      setBoard((previous) => {
        if (!previous) return previous
        const items = new Map(previous.columns[status].items.map((item) => [item.task.id, item]))
        for (const item of next.items) items.set(item.task.id, item)
        return {
          ...previous,
          columns: { ...previous.columns, [status]: { ...next, items: [...items.values()] } },
        }
      })
      setError(null)
    } catch {
      if (current === generation.current) setError('无法加载更多任务')
    } finally {
      if (current === generation.current) setRefreshing(false)
    }
  }
  return {
    board,
    setBoard,
    error,
    refreshing,
    connection,
    loadMore,
    refresh: () => setRevision((value) => value + 1),
  }
}
