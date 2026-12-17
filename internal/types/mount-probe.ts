import { z } from 'zod'

/** A single AFS share name, matching the existing CP share creation constraint. */
// Unlike $, the final assertion also rejects a trailing newline.
export const MountNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}(?![\s\S])/)
const id = z.string().min(1)
const timestamp = z.iso.datetime({ offset: true })

export const MOUNT_PROBE_ROUTE = '/mounts/:mount_name/probe' as const
export const MOUNT_PROBE_ROOT = '/mnt/afs' as const
export const TEAMWORK_MOUNT_PROBE_ROUTE = '/teamwork-mounts/:mount_name/probe' as const
export const TEAMWORK_MOUNT_ROOT = '/mnt/teamwork' as const
export const TeamworkMountNameSchema = z.string().regex(/^tw-[a-f0-9]{32}(?![\s\S])/)
export type MountProbeRoot = typeof MOUNT_PROBE_ROOT | typeof TEAMWORK_MOUNT_ROOT

/** Parsed URL path and query together; no body, owner, arbitrary path, or credential. */
export const MountProbeRequestSchema = z.strictObject({
  mount_name: MountNameSchema,
  workspace_id: id,
  expected_runtime_instance_id: id,
})
export type MountProbeRequest = z.infer<typeof MountProbeRequestSchema>

const identity = {
  workspace_id: id,
  runtime_instance_id: id,
  mount_name: MountNameSchema,
}
const mounted = {
  kernel_mount_id: z.number().int().positive(),
  filesystem_type: id,
}

/** Mode describes this exact mountpoint in this namespace, not AFS directory identity. */
export const MountObservationSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('read_only'), ...mounted }),
  z.strictObject({ mode: z.literal('read_write'), ...mounted }),
  // No exact mount entry. This does NOT say the underlying path is inaccessible.
  z.strictObject({ mode: z.literal('absent') }),
])
export type MountObservation = z.infer<typeof MountObservationSchema>

export const MountProbeOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    ...identity,
    outcome: z.literal('observed'),
    authoritative: z.literal(true),
    source: z.literal('linux_mountinfo'),
    observed_at: timestamp,
    observation: MountObservationSchema,
  }),
  z.strictObject({
    ...identity,
    outcome: z.literal('not_authoritative'),
    authoritative: z.literal(false),
    checked_at: timestamp,
    reason: z.enum([
      'unsupported_platform',
      'namespace_unverified',
      'mountinfo_unavailable',
      'mountinfo_invalid',
      'ambiguous_mount',
      'unsafe_path',
      'nested_mount',
    ]),
  }),
])
export type MountProbeOutcome = z.infer<typeof MountProbeOutcomeSchema>

/** HTTP status must agree with this body; errors never carry observations. */
export const MountProbeErrorSchema = z.discriminatedUnion('code', [
  z.strictObject({
    code: z.literal('invalid_request'),
    status: z.literal(400),
    message: id,
  }),
  z.strictObject({
    code: z.literal('unauthenticated'),
    status: z.literal(401),
    message: id,
  }),
  z.strictObject({
    code: z.literal('not_found'),
    status: z.literal(404),
    message: id,
  }),
  z.strictObject({
    code: z.literal('runtime_instance_mismatch'),
    status: z.literal(412),
    message: id,
  }),
  z.strictObject({
    code: z.literal('probe_unavailable'),
    status: z.literal(503),
    message: id,
  }),
])
export type MountProbeError = z.infer<typeof MountProbeErrorSchema>

export function mountProbeJsonSchemas() {
  return {
    request: z.toJSONSchema(MountProbeRequestSchema),
    outcome: z.toJSONSchema(MountProbeOutcomeSchema),
    error: z.toJSONSchema(MountProbeErrorSchema),
  }
}
