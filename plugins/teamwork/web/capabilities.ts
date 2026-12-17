import { useEffect, useState } from 'react'
import type { Capabilities, TeamworkClient } from '../contracts/index.js'

export function useCapabilities(client: TeamworkClient, revision: number) {
  const [value, setValue] = useState<Capabilities | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reconnects and task events refresh capabilities.
  useEffect(() => {
    let current = true
    client.capabilities().then(
      (next) => {
        if (current) setValue(next)
      },
      () => {
        if (current) setValue(null)
      },
    )
    return () => {
      current = false
    }
  }, [client, revision])
  return value
}
