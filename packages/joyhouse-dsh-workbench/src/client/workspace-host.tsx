import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useNavigation } from '@joyhouse/ui'
import type { Navigation } from '@joyhouse/ui'
import type { JoyHouseGatewayInjected } from './gateway-settings.tsx'
import type { WorkspaceDock } from './workspace-dock.ts'

export interface WorkspaceInjected extends JoyHouseGatewayInjected { navigation: Navigation; dock: WorkspaceDock }
type Props = PropsRuntime<'shell.overlay'> & PropsRenderSlots<'joyhouse.workspace'> & WorkspaceInjected

/** Native routing owns layout. This component only supplies our portal's mount. */
export function WorkspaceMount({ dock }: { dock: WorkspaceDock }): React.JSX.Element {
  return <div data-joyhouse-workspace-dock ref={dock.attach} style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0 }} />
}

/** One persistent portal target keeps editors alive when native main keys unmount. */
export function WorkspaceHost({ navigation, dock, t, renderSlot }: Props): React.JSX.Element {
  const state = useNavigation(navigation)
  const target = useSyncExternalStore(dock.subscribe, dock.getSnapshot, dock.getSnapshot)
  const parking = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLElement>(null)
  const [surface] = useState(() => {
    const element = document.createElement('div')
    Object.assign(element.style, { display: 'flex', flex: '1', minWidth: '0', minHeight: '0' })
    return element
  })
  useLayoutEffect(() => {
    const parent = target ?? parking.current
    parent?.appendChild(surface)
    return () => { surface.remove() }
  }, [target, surface])

  useLayoutEffect(() => {
    if (!state.active || !target) return
    const previousFocus = document.activeElement
    // Only the explicitly covered outer seats are inert during focus mode.
    const originals = (state.focused ? ['sidebar', 'rightbar', 'shell.leading', 'shell.bottom'] : []).flatMap(slot => {
      const element = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)
      if (!element) return []
      const record = { element, inert: element.inert }
      element.inert = true
      return [record]
    })
    root.current?.focus({ preventScroll: true })
    return () => {
      for (const { element, inert } of originals) element.inert = inert
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected && !previousFocus.closest('[hidden]')) previousFocus.focus({ preventScroll: true })
    }
  }, [state.active, state.focused, target])

  const controls = <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
    <button type="button" aria-pressed={state.focused} onClick={() => navigation.toggleFocus()} style={CONTROL}>{t(state.focused ? 'workspaceExitFocus' : 'workspaceFocus')}</button>
    <button type="button" onClick={() => navigation.chat()} style={CONTROL}>{t('workspaceChat')}</button>
  </div>
  return <>
    <div ref={parking} hidden />
    <style>{`[data-joyhouse-sidebar-trigger][aria-current="page"] { background: var(--dsw-alias-interactive-bg-active) !important; color: var(--dsw-alias-state-business-primary) !important; }`}</style>
    {createPortal(<section ref={root} tabIndex={-1} data-joyhouse-workspace-host role="region" aria-label={t('workspaceLabel')}
      style={{ position: state.focused ? 'fixed' : 'relative', ...(state.focused ? { inset: 'var(--dsh-frame-chrome-top, 0px) 0 0', zIndex: 100 } : {}), display: state.active ? 'flex' : 'none', flex: 1, flexDirection: 'column', pointerEvents: 'auto', overflow: 'hidden', minWidth: 0, minHeight: 0, paddingTop: 'var(--dsh-frame-top-clearance, 0px)', background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)', outline: 'none' }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault(); event.stopPropagation()
        if (state.focused) navigation.toggleFocus()
        else navigation.chat()
      }}>
      {renderSlot('joyhouse.workspace', { navigation, state, controls }) as React.ReactNode}
    </section>, surface)}
  </>
}
const CONTROL: React.CSSProperties = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary)', padding: '5px 10px', font: 'inherit', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }
