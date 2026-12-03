import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { Navigation } from '@joyhouse/ui'
import type { JoyHouseGatewayInjected } from './gateway-settings.tsx'
import { JoyHouseWorkbenchAction } from './workbench-action.tsx'

type SidebarActionsProps = PropsRuntime<'sidebar.footer.action'> & InjectFace<JoyHouseGatewayInjected> & { navigation: Navigation }

/** Own the vertical layout inside the upstream footer's horizontal slot row. */
export function JoyHouseSidebarActions(props: SidebarActionsProps): React.JSX.Element {
  const { wide } = props
  return (
    <div data-joyhouse-sidebar-action style={{ display: 'flex', flexDirection: 'column', width: wide ? '100%' : 36, minWidth: 0 }}>
      <style>{`[data-slot="sidebar.footer.action"] { display: flex !important; flex-direction: column; align-items: stretch; gap: 0; width: 100%; min-width: 0; } [data-joyhouse-sidebar-trigger]:hover { background: var(--dsw-alias-interactive-bg-hover) !important; }`}</style>
      <JoyHouseWorkbenchAction {...props} />
    </div>
  )
}
