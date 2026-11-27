import type { ComponentType } from 'react'
import { z } from 'zod'
import type { HostSessionViewProps } from '../../../internal/types/plugin-extensions.js'

export type { HostSessionViewProps } from '../../../internal/types/plugin-extensions.js'
export type HostSessionView = ComponentType<HostSessionViewProps>
export const PluginManifestSchema = z.strictObject({
  id: z.literal('teamwork'),
  version: z.string().min(1),
  protocol_major: z.literal(1),
  fleet_app: z.strictObject({
    id: z.literal('teamwork'),
    title: z.string().min(1),
    entry: z.string().min(1),
  }),
  capabilities: z.array(z.enum(['session_view', 'business_events'])),
})
export type PluginManifest = z.infer<typeof PluginManifestSchema>
