import { WorkspacesApp } from '@/components/home/WorkspacesApp'
import { StatsApp } from '@/components/home/stats/StatsApp'
import {
  AdminApp,
  ConnectorsApp,
  CredentialsApp,
  EnvironmentsApp,
  LibraryApp,
  MemoryStoresApp,
  ModelsApp,
  OAuthAppsApp,
  ServiceTokensApp,
  TagsApp,
  TeamsApp,
  TeamworkApp,
} from '@/components/shell/apps/wsApps'
import { useAuth } from '@/contexts/AuthContext'
import type { AppComponentProps, AppDefinition } from '@/lib/app-registry'
import {
  getFleetPluginApp, getFleetPluginDescriptors, getLazyRegistryVersion, subscribeLazyRegistry,
} from '@/lib/plugin-lazy-registry'
import { ensurePluginLoaded } from '@/lib/plugin-loader'
import { createElement, useEffect, useMemo, useState, useSyncExternalStore, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'

const wrappers = new Map<string, ComponentType<AppComponentProps>>()

function componentFor(pluginId: string, id: string): ComponentType<AppComponentProps> {
  const key = JSON.stringify([pluginId, id])
  const cached = wrappers.get(key)
  if (cached) return cached
  function FleetPluginApp(props: AppComponentProps) {
    const { t } = useTranslation()
    const [attempt, setAttempt] = useState(0)
    const [failed, setFailed] = useState(false)
    useSyncExternalStore(subscribeLazyRegistry, getLazyRegistryVersion)
    const Component = getFleetPluginApp(pluginId, id)
    useEffect(() => {
      if (Component) return
      let active = true
      setFailed(false)
      ensurePluginLoaded(pluginId).then(
        () => { if (active && !getFleetPluginApp(pluginId, id)) setFailed(true) },
        () => { if (active) setFailed(true) },
      )
      return () => { active = false }
    }, [Component, attempt])
    if (Component) return createElement(Component, props)
    if (failed) {
      return createElement('button', {
        type: 'button',
        onClick: () => setAttempt(current => current + 1),
      }, t('common.actions.retry', { defaultValue: 'Retry' }))
    }
    return createElement('p', { role: 'status' }, t('common.loading'))
  }
  wrappers.set(key, FleetPluginApp)
  return FleetPluginApp
}

/**
 * Fleet-scope app registry. Built-ins here are user-scoped (no workspace
 * dependency): the workspaces grid, the global resource libraries, and
 * platform-level config. Apps that need a running workspace (chat, files,
 * terminal, sandbox, ...) only appear in ws scope (`useWsApps`).
 */
export function useFleetApps(): AppDefinition[] {
  const { t } = useTranslation()
  const { user } = useAuth()
  const registryVersion = useSyncExternalStore(subscribeLazyRegistry, getLazyRegistryVersion)

  return useMemo(() => {
    const apps: AppDefinition[] = []

    // Fleet landing trio — three focused apps that compose a dashboard via
    // the default 3-col layout. Users can close/move any one.
    apps.push({
      id: 'workspaces',
      label: t('components.shell.workspacesApp.appLabel'),
      Component: WorkspacesApp,
      group: 'agent',
    })
    apps.push({
      id: 'tags',
      label: t('pages.workspace.tabs.tags'),
      Component: TagsApp,
      group: 'agent',
    })
    apps.push({
      id: 'activity',
      label: t('components.shell.activityApp.appLabel'),
      Component: StatsApp,
      group: 'agent',
    })

    // Capability — global resource browsers
    apps.push({
      id: 'library',
      label: t('pages.workspace.tabs.library'),
      Component: LibraryApp,
      group: 'capability',
    })
    apps.push({
      id: 'memory-stores',
      label: t('pages.workspace.tabs.memoryStores'),
      Component: MemoryStoresApp,
      group: 'capability',
    })
    apps.push({
      id: 'teamwork',
      label: t('pages.workspace.tabs.teamwork'),
      Component: TeamworkApp,
      group: 'agent',
      badge: 'preview',
    })

    // Connection — agent-facing integrations
    apps.push({
      id: 'connectors',
      label: t('pages.workspace.tabs.connectors'),
      Component: ConnectorsApp,
      group: 'connection',
    })
    apps.push({
      id: 'service-tokens',
      label: t('pages.workspace.tabs.serviceTokens'),
      Component: ServiceTokensApp,
      group: 'connection',
    })
    apps.push({
      id: 'credentials',
      label: t('pages.workspace.tabs.credentials'),
      Component: CredentialsApp,
      group: 'connection',
    })
    apps.push({
      id: 'environments',
      label: t('pages.workspace.tabs.environments'),
      Component: EnvironmentsApp,
      group: 'connection',
    })

    // System — platform config
    apps.push({
      id: 'models',
      label: t('pages.workspace.tabs.models'),
      Component: ModelsApp,
      group: 'system',
    })
    apps.push({
      id: 'teams',
      label: t('pages.workspace.tabs.teams'),
      Component: TeamsApp,
      group: 'system',
    })
    apps.push({
      id: 'oauth-apps',
      label: t('pages.workspace.tabs.oauthApps'),
      Component: OAuthAppsApp,
      group: 'system',
    })
    if (user?.role === 'admin') {
      apps.push({
        id: 'admin',
        label: t('pages.workspace.tabs.admin'),
        Component: AdminApp,
        group: 'system',
      })
    }

    for (const entry of getFleetPluginDescriptors()) {
      apps.push({
        id: `plugin:${entry.pluginId}:${entry.id}`,
        label: entry.title,
        Component: componentFor(entry.pluginId, entry.id),
        group: 'extension',
      })
    }
    return apps
  }, [t, user?.role, registryVersion])
}
