import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MOUNT_PROBE_ROOT,
  MOUNT_PROBE_ROUTE,
  MountNameSchema,
  MountProbeErrorSchema,
  MountProbeOutcomeSchema,
  type MountProbeRequest,
  MountProbeRequestSchema,
  mountProbeJsonSchemas,
} from '../../../../internal/types/mount-probe.js'

const request = {
  mount_name: 'review-1',
  workspace_id: 'workspace-1',
  expected_runtime_instance_id: 'instance-1',
} satisfies MountProbeRequest
const identity = {
  workspace_id: request.workspace_id,
  runtime_instance_id: request.expected_runtime_instance_id,
  mount_name: request.mount_name,
}
const observed = {
  ...identity,
  outcome: 'observed',
  authoritative: true,
  source: 'linux_mountinfo',
  observed_at: '2026-10-27T04:00:00Z',
  observation: {
    mode: 'read_only',
    kernel_mount_id: 42,
    filesystem_type: 'fuse',
  },
}
const unavailable = {
  ...identity,
  outcome: 'not_authoritative',
  authoritative: false,
  checked_at: '2026-10-27T04:00:00Z',
  reason: 'namespace_unverified',
}

describe('mount probe wire contract (no live runtime or AFS)', () => {
  it('exports the public subpath and fixed route/root', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../../../internal/types/package.json', import.meta.url), 'utf8'),
    )
    expect(pkg.exports['./mount-probe']).toBe('./mount-probe.ts')
    expect(MOUNT_PROBE_ROUTE).toBe('/mounts/:mount_name/probe')
    expect(MOUNT_PROBE_ROOT).toBe('/mnt/afs')
    expect(MountProbeRequestSchema.parse(request)).toEqual(request)
  })

  it.each(['a', '0', 'review-1', 'a'.repeat(48)])('accepts CP share name %s', (name) => {
    expect(MountNameSchema.safeParse(name).success).toBe(true)
  })
  it.each([
    '',
    '.',
    '..',
    '../secret',
    '/etc/passwd',
    'a/b',
    'a\\b',
    '%2e%2e',
    '%252f',
    'A',
    '-a',
    'a_b',
    'a.b',
    'a b',
    'a\n',
    'a\0',
    '分享',
    'a'.repeat(49),
  ])('rejects unsafe or unsupported name %j', (name) => {
    expect(MountProbeRequestSchema.safeParse({ ...request, mount_name: name }).success).toBe(false)
  })

  it('rejects missing identity, repeated query values and caller supplied authority', () => {
    for (const field of ['workspace_id', 'expected_runtime_instance_id', 'mount_name']) {
      const incomplete: Record<string, unknown> = { ...request }
      delete incomplete[field]
      expect(MountProbeRequestSchema.safeParse(incomplete).success).toBe(false)
      expect(MountProbeRequestSchema.safeParse({ ...request, [field]: '' }).success).toBe(false)
      expect(MountProbeRequestSchema.safeParse({ ...request, [field]: ['x', 'y'] }).success).toBe(
        false,
      )
    }
    for (const field of ['path', 'owner_id', 'caller', 'external_id', 'op_id', 'access_key']) {
      expect(MountProbeRequestSchema.safeParse({ ...request, [field]: 'spoofed' }).success).toBe(
        false,
      )
    }
  })

  it.each(['read_only', 'read_write', 'absent'])('accepts current %s observations', (mode) => {
    const observation = mode === 'absent' ? { mode } : { ...observed.observation, mode }
    expect(MountProbeOutcomeSchema.safeParse({ ...observed, observation }).success).toBe(true)
  })
  it('does not allow absence, unknown or errors to masquerade as mounted read-only evidence', () => {
    for (const observation of [
      { mode: 'unknown' },
      { mode: 'read_only' },
      { mode: 'absent', kernel_mount_id: 42, filesystem_type: 'fuse' },
      { mode: 'read_only', kernel_mount_id: 0, filesystem_type: 'fuse' },
      { mode: 'read_only', kernel_mount_id: 1.5, filesystem_type: 'fuse' },
      { mode: 'read_only', kernel_mount_id: 42, filesystem_type: '' },
    ]) {
      expect(MountProbeOutcomeSchema.safeParse({ ...observed, observation }).success).toBe(false)
    }
    expect(MountProbeOutcomeSchema.safeParse({ ...observed, authoritative: false }).success).toBe(
      false,
    )
    expect(MountProbeOutcomeSchema.safeParse({ ...unavailable, authoritative: true }).success).toBe(
      false,
    )
    expect(
      MountProbeOutcomeSchema.safeParse({
        ...unavailable,
        observation: observed.observation,
      }).success,
    ).toBe(false)
    expect(
      MountProbeOutcomeSchema.safeParse({
        ...unavailable,
        observed_at: observed.observed_at,
      }).success,
    ).toBe(false)
  })

  it.each([
    'unsupported_platform',
    'namespace_unverified',
    'mountinfo_unavailable',
    'mountinfo_invalid',
    'ambiguous_mount',
    'unsafe_path',
    'nested_mount',
  ])('represents %s without a mode', (reason) => {
    expect(MountProbeOutcomeSchema.safeParse({ ...unavailable, reason }).success).toBe(true)
  })

  it('requires dated, identified, source-specific evidence and rejects invalidation claims', () => {
    for (const patch of [
      { observed_at: 'yesterday' },
      { observed_at: '2026-10-27T04:00:00' },
      { runtime_instance_id: '' },
      { workspace_id: '' },
      { source: 'afs_bootstrap' },
      { old_operation_invalidated: true },
      { op_id: 'old' },
      { external_id: 'dir-1' },
      { digest: 'pretend' },
    ]) {
      expect(MountProbeOutcomeSchema.safeParse({ ...observed, ...patch }).success).toBe(false)
    }
  })

  it.each([
    ['invalid_request', 400],
    ['unauthenticated', 401],
    ['not_found', 404],
    ['runtime_instance_mismatch', 412],
    ['probe_unavailable', 503],
  ])('binds %s to HTTP %s without an observation', (code, status) => {
    const error = { code, status, message: 'Request refused' }
    expect(MountProbeErrorSchema.safeParse(error).success).toBe(true)
    expect(MountProbeErrorSchema.safeParse({ ...error, status: 200 }).success).toBe(false)
    expect(
      MountProbeErrorSchema.safeParse({
        ...error,
        observation: observed.observation,
      }).success,
    ).toBe(false)
    expect(MountProbeOutcomeSchema.safeParse(error).success).toBe(false)
  })

  it('exports JSON-compatible Zod 4 schemas without transforms or hidden refinements', () => {
    const schemas = mountProbeJsonSchemas()
    expect(Object.keys(schemas)).toEqual(['request', 'outcome', 'error'])
    for (const schema of Object.values(schemas)) {
      expect(JSON.parse(JSON.stringify(schema))).toEqual(schema)
      expect(schema.$schema).toContain('2020-12')
    }
    expect(schemas.request.additionalProperties).toBe(false)
  })
})
