import { InvalidationEventSchema, type TeamworkClient } from '../contracts/index.js'

const reconnectMs = 2_000
export const subscribeToTeamwork: TeamworkClient['subscribe'] = (observer) => {
  const connection = new AbortController()
  let retry: ReturnType<typeof setTimeout> | undefined
  let cursor: string | undefined
  async function connect() {
    const headers = new Headers({ Accept: 'text/event-stream', 'X-Teamwork-Protocol': '1' })
    if (cursor) headers.set('Last-Event-ID', cursor)
    observer.onConnection('connecting')
    try {
      const response = await fetch('/api/teamwork/events', {
        headers,
        signal: connection.signal,
        credentials: 'same-origin',
      })
      if (response.status === 401 || response.status === 403) {
        observer.onConnection('disconnected')
        return
      }
      if (
        !response.ok ||
        !response.body ||
        !response.headers.get('content-type')?.includes('text/event-stream')
      ) {
        throw new Error('Event subscription unavailable')
      }
      if (connection.signal.aborted) return
      observer.onConnection('connected')
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let pending = ''
      function deliver(frame: string) {
        const lines = frame.split('\n')
        if (!lines.includes('event: invalidation')) return
        const data = lines
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        const parsed = InvalidationEventSchema.parse(JSON.parse(data))
        if (cursor && BigInt(parsed.id) <= BigInt(cursor)) return
        cursor = parsed.id
        observer.onEvent(parsed)
      }
      try {
        while (!connection.signal.aborted) {
          const next = await reader.read()
          if (next.done) break
          pending = (pending + next.value).replaceAll('\r\n', '\n')
          let boundary = pending.indexOf('\n\n')
          while (boundary !== -1) {
            deliver(pending.slice(0, boundary))
            pending = pending.slice(boundary + 2)
            boundary = pending.indexOf('\n\n')
          }
          if (pending.length > 1_048_576) throw new Error('Invalid event frame')
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
    } catch {
      if (connection.signal.aborted) return
    }
    if (!connection.signal.aborted) {
      observer.onConnection('disconnected')
      retry = setTimeout(() => {
        void connect()
      }, reconnectMs)
    }
  }
  void connect()
  return () => {
    connection.abort()
    if (retry) clearTimeout(retry)
  }
}
