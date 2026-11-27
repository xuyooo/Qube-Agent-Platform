import type { ComponentType } from 'react'
import { z } from 'zod'
import type { NativeQuestion } from '../../../internal/types/native-execution.js'

export interface HostSessionViewProps {
  workspace_id: string
  session_id: string
  read_only: true
  agent_type?: string
  question?: NativeQuestion | null
  onRespond(questionRequestId: string, answers: Record<string, string>): Promise<void>
}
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
