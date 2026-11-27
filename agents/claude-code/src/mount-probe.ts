import { constants } from 'node:fs'
import { lstat, open, readFile, type FileHandle } from 'node:fs/promises'
import * as M from '../../../internal/types/mount-probe.js'
import { mountNamespace } from './runtime-process.js'
import { runtimeInstanceId } from './managed-security.js'

type Reason = Extract<M.MountProbeOutcome, { outcome: 'not_authoritative' }>['reason']
class ObservationError extends Error { constructor(readonly reason: Reason) { super(reason) } }
const fail = (reason: Reason): never => { throw new ObservationError(reason) }
type Mount = { id: number; point: string; fs: string; mode: 'read_only' | 'read_write'; line: string }
function decode(value: string): string {
  if (/\\(?!040|011|012|134)/.test(value)) return fail('mountinfo_invalid')
  return value.replace(/\\(040|011|012|134)/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))
}
function mode(value: string): 'ro' | 'rw' {
  const values = value.split(',').filter(x => x === 'ro' || x === 'rw')
  if (values.length !== 1) return fail('mountinfo_invalid')
  return values[0] as 'ro' | 'rw'
}
function parse(text: string): Mount[] {
  if (!text.endsWith('\n') || text.length === 1) return fail('mountinfo_invalid')
  const ids = new Set<number>()
  return text.slice(0, -1).split('\n').map(line => {
    const parts = line.split(' - ')
    if (parts.length !== 2) return fail('mountinfo_invalid')
    const left = parts[0].split(' '), right = parts[1].split(' ')
    if (left.length < 6 || right.length !== 3 || [...left, ...right].some(x => !x)) return fail('mountinfo_invalid')
    if (!/^\d+$/.test(left[0]) || !/^\d+$/.test(left[1]) || !/^\d+:\d+$/.test(left[2])) return fail('mountinfo_invalid')
    const id = Number(left[0])
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) return fail('mountinfo_invalid')
    ids.add(id)
    const point = decode(left[4])
    const root = decode(left[3])
    if (!point.startsWith('/') || !root.startsWith('/') || point.includes('\0')) return fail('mountinfo_invalid')
    const perMount = mode(left[5]), superblock = mode(right[2])
    return { id, point, fs: right[0], line, mode: perMount === 'ro' || superblock === 'ro' ? 'read_only' : 'read_write' }
  })
}
async function snapshot(): Promise<Mount[]> {
  let text: string
  try { text = await readFile('/proc/self/mountinfo', 'utf8') }
  catch { return fail('mountinfo_unavailable') }
  return parse(text)
}
function relevant(mounts: Mount[], target: string) {
  return mounts.filter(m => m.point === '/' || m.point === target || target.startsWith(`${m.point}/`) || m.point.startsWith(`${target}/`))
}

/** Metadata-only descriptor walk; never opens a file inside the share. Pinned
 * parent descriptors prevent a renamed ancestor from redirecting child opens.
 */
async function paths(mountRoot: M.MountProbeRoot, mountName: string, handles: FileHandle[]) {
  const target = `${mountRoot}/${mountName}`
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
  const root = await open('/mnt', flags); handles.push(root)
  const parent = await open(`/proc/self/fd/${root.fd}/${mountRoot.slice('/mnt/'.length)}`, flags)
  handles.push(parent)
  let leaf: FileHandle | undefined
  try { leaf = await open(`/proc/self/fd/${parent.fd}/${mountName}`, flags); handles.push(leaf) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  async function unchanged() {
    for (const [path, handle] of [['/mnt', root], [mountRoot, parent], [target, leaf]] as const) {
      let current
      try { current = await lstat(path, { bigint: true }) }
      catch (error) {
        if (!handle && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
        return false
      }
      if (!handle || current.isSymbolicLink() || !current.isDirectory()) return false
      const pinned = await handle.stat({ bigint: true })
      if (current.dev !== pinned.dev || current.ino !== pinned.ino || current.ctimeNs !== pinned.ctimeNs) return false
    }
    return true
  }
  return { unchanged, present: Boolean(leaf) }
}

export async function observeMount(input: M.MountProbeRequest, mountRoot: M.MountProbeRoot): Promise<M.MountProbeOutcome> {
  const identity = { workspace_id: input.workspace_id, runtime_instance_id: runtimeInstanceId, mount_name: input.mount_name }
  const handles: FileHandle[] = []
  try {
    if (process.platform !== 'linux') fail('unsupported_platform')
    const namespace = mountNamespace()
    if (!namespace) fail('namespace_unverified')
    const target = `${mountRoot}/${input.mount_name}`
    const before = relevant(await snapshot(), target)
    let checked: Awaited<ReturnType<typeof paths>>
    try {
      checked = await paths(mountRoot, input.mount_name, handles)
      if (!(await checked.unchanged())) fail('unsafe_path')
    } catch { return fail('unsafe_path') }
    const points = new Set<string>()
    for (const mount of before) {
      if (points.has(mount.point)) fail('ambiguous_mount')
      points.add(mount.point)
      if (mount.point.startsWith(`${target}/`)) fail('nested_mount')
    }
    const exact = before.find(m => m.point === target)
    if (exact && !checked.present) fail('unsafe_path')
    const after = relevant(await snapshot(), target)
    if (JSON.stringify(before) !== JSON.stringify(after)) fail('ambiguous_mount')
    if (!(await checked.unchanged())) fail('unsafe_path')
    if (mountNamespace() !== namespace) fail('namespace_unverified')
    // One more snapshot brackets the final path/namespace checks.
    if (JSON.stringify(after) !== JSON.stringify(relevant(await snapshot(), target))) fail('ambiguous_mount')
    return M.MountProbeOutcomeSchema.parse({ ...identity, outcome: 'observed', authoritative: true,
      source: 'linux_mountinfo', observed_at: new Date().toISOString(), observation: exact
        ? { mode: exact.mode, kernel_mount_id: exact.id, filesystem_type: exact.fs } : { mode: 'absent' } })
  } catch (error) {
    return { ...identity, outcome: 'not_authoritative', authoritative: false,
      checked_at: new Date().toISOString(), reason: error instanceof ObservationError ? error.reason : 'unsafe_path' }
  } finally { await Promise.all(handles.map(h => h.close().catch(() => {}))) }
}
