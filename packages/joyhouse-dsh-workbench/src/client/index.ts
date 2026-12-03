/** JoyHouse product onboarding and workbench entries in documented DSH slots. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: supplies the layout-owned `sidebar` slot declaration used by the
// sidebar package's exported contract.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import {JoyhouseAccountMenu} from './account-menu.tsx'
import {hasJoyHouseDesktopHost} from './gateway-bridge.ts'
import { product } from './product.ts'
import { createNavigation } from '@joyhouse/ui'
import { createWorkspaceDock } from './workspace-dock.ts'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { WorkspaceHost, WorkspaceMount } from './workspace-host.tsx'
import { WorkbenchPanel } from './workbench-action.tsx'
import { LifeOSBrandMark, LifeOSBrandName } from './brand.tsx'
import { JoyHouseSidebarActions } from './sidebar-actions.tsx'
import { JoyHouseGatewaySettings } from './gateway-settings.tsx'
import type { JoyHouseGatewayInjected } from './gateway-settings.tsx'
import { en, zh, type JoyHouseKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** JoyHouse product onboarding and workbench copy. */
    'joyhouse.workbench': JoyHouseKey
  }
}

const NS = 'joyhouse.workbench'

/** The client services required for locale-aware onboarding and sidebar UI. */
export const inject = ['slots', 'locale', 'layout']

/**
 * Registers the workbench trigger and knowledge entry in the official sidebar.
 * @param ctx - DSH browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'joyhouse-workbench: copy dictionaries')
  const t = ctx.locale.bind(NS) as JoyHouseGatewayInjected['t']

  if (hasJoyHouseDesktopHost()) ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher', priority: -100, locale: NS, inject: () => ({t}),
  }, JoyhouseAccountMenu))

  const panelId = 'joyhouse-workspaces' as MainPanelId
  const dock = createWorkspaceDock()
  const navigation = createNavigation(active => {
    if (active) ctx.layout.selectPanel(panelId)
    else if (ctx.layout.panelInfo.getSnapshot().activePanelId === panelId) ctx.layout.selectPanel(null)
  })
  ctx.effect(() => ctx.layout.panelInfo.subscribe(() => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== panelId) navigation.chat()
  }), 'joyhouse-workbench: native navigation')
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panelId, inject: () => ({ dock }),
  }, WorkspaceMount))
  ctx.provide('joyhouseNavigation', navigation)
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'joyhouse-workspaces',
    children: { 'joyhouse.workspace': { kind: 'list', scope: 'root' } },
    inject: () => ({ t, navigation, dock }),
  }, WorkspaceHost))
  if (product.edition === 'life') {
  ctx.slots.inject('joyhouse.workspace', () => ctx.slots.register({
    name: 'joyhouse.workspace', id: 'workbench', inject: () => ({ t }),
  }, WorkbenchPanel))

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'joyhouse-gateway',
    order: 20,
    label: () => t('gatewayEntry'),
    inject: (): JoyHouseGatewayInjected => ({ t }),
  }, JoyHouseGatewaySettings))

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'joyhouse-workbench',
    order: -10,
    inject: () => ({ t, navigation }),
  }, JoyHouseSidebarActions))

  }

  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({
    name: 'sidebar.brand.mark', priority: -100,
  }, LifeOSBrandMark))
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
    name: 'sidebar.brand.name', priority: -100,
  }, LifeOSBrandName))
}
