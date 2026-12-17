// Lifetime ownership, independent of SSE writers and of the active turn map.
const sessions = new Set<string>()
export const isManagedSession = (id: string) => sessions.has(id)
export const ownManagedSession = (id: string) => { sessions.add(id) }
