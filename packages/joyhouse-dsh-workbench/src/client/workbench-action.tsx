import { useId } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { ModulePane, useNavigation } from '@joyhouse/ui'
import type { Navigation, WorkspaceProps } from '@joyhouse/ui'
import type { JoyHouseGatewayInjected } from './gateway-settings.tsx'
type WorkbenchActionProps = PropsRuntime<'sidebar.footer.action'> & JoyHouseGatewayInjected & { navigation: Navigation }

const WORKSPACES = [
  {
    eyebrow: 'NOW',
    name: 'Agent 工作区',
    detail: '继续使用 Harness 的会话、工具、审批与工作区能力。',
    status: '当前可用',
    color: 'var(--dsw-alias-state-business-primary)',
    action: undefined,
  },
  {
    eyebrow: 'KNOWLEDGE',
    name: '资料中心',
    detail: '保存工作日志、笔记和图片，用双链与标签组织个人资料。',
    status: '当前可用',
    color: 'var(--dsw-alias-state-warn-label)',
    action: 'knowledge',
  },
  {
    eyebrow: 'RESEARCH',
    name: '研究工作台',
    detail: '把研究任务、来源和结论组织为可回看的成果。',
    status: '规划中',
    color: 'var(--dsw-alias-state-business-primary)',
    action: undefined,
  },
  {
    eyebrow: 'GROWTH',
    name: '成长工作台',
    detail: '将目标、行动与复盘串成持续推进的个人循环。',
    status: '规划中',
    color: 'var(--dsw-alias-state-business-primary)',
    action: undefined,
  },
] as const

export function JoyHouseWorkbenchAction({ wide, t, navigation }: WorkbenchActionProps): React.JSX.Element {
  const state = useNavigation(navigation)
  return (
<button
        data-joyhouse-sidebar-trigger
        type="button"
        title={t('workbenchOpen')}
        aria-label={t('workbenchOpen')}
        aria-current={state.active === 'workbench' ? 'page' : undefined}
        onClick={() => navigation.open('workbench')}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: wide ? 'flex-start' : 'center',
          gap: wide ? 'var(--dsh-sidebar-label-gap, 6px)' : 0,
          width: wide ? '100%' : 36,
          height: wide ? 42 : 36,
          margin: wide ? '4px 0' : '8px 0 10px',
          padding: wide ? '0 calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px))' : 0,
          boxSizing: 'border-box',
          flexShrink: 0,
          border: 0,
          borderInline: wide ? 'var(--dsh-sidebar-paint-inset, 3px) solid transparent' : 0, backgroundClip: wide ? 'padding-box' : 'border-box', borderRadius: 'var(--dsw-radius-md, 12px)',
          background: 'transparent',
          color: 'inherit',
          cursor: 'pointer',
          fontFamily: 'inherit', fontSize: 14, lineHeight: '22px',
          textAlign: 'left', overflow: 'hidden',
        }}
      >
        <svg aria-hidden="true" width={wide ? 16 : 18} height={wide ? 16 : 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flex: `0 0 ${wide ? 16 : 18}px` }}>
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <path d="M3 9h18M9 9v12" />
        </svg>
        {wide && (
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('workbenchEntry')}
          </span>
        )}
      </button>
  )
}

export function WorkbenchPanel({ navigation, state, controls, t }: WorkspaceProps & JoyHouseGatewayInjected): React.JSX.Element {
  const titleId = useId()
  return <ModulePane id="workbench" state={state}>
    <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 18px', borderBottom: '1px solid var(--dsw-alias-border-l2)', flexShrink: 0 }}>
      <strong>{t('workbenchEntry')}</strong>{controls}
    </header>
    <section aria-labelledby={titleId} style={{ flex: 1, minHeight: 0, overflow: 'auto', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-1)' }}>
            <div style={{ position: 'relative', padding: 'clamp(24px, 5vw, 42px)' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 20 }}>
                <div>
                  <p style={{ margin: '0 0 12px', color: 'var(--dsw-alias-state-business-primary)', fontSize: 11, fontWeight: 750, letterSpacing: '.16em' }}>
                    JOYHOUSE LIFE OS
                  </p>
                  <h2 id={titleId} style={{ margin: 0, fontSize: 'clamp(28px, 5vw, 42px)', lineHeight: 1.08, letterSpacing: '-.035em' }}>
                    让智能体成为你的长期工作伙伴
                  </h2>
                </div>

              </div>

              <p style={{ maxWidth: 560, margin: '18px 0 28px', color: 'var(--dsw-alias-label-secondary)', fontSize: 15, lineHeight: 1.7 }}>
                Joyhouse Life OS 拥有产品体验与个人工作台；DeepSeek Harness 提供经过验证的会话、工具、审批和本地运行能力。
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                {WORKSPACES.map(workspace => (
                  <article
                    key={workspace.name}
                    onClick={() => {
                      if (workspace.action === 'knowledge') {
                        navigation.open('knowledge')
                      }
                    }}
                    style={{
                      minHeight: 164,
                      padding: 18,
                      border: '1px solid var(--dsw-alias-border-l2)',
                      borderRadius: 16,
                      background: 'var(--dsw-alias-bg-module-platform)',
                      cursor: workspace.action === 'knowledge' ? 'pointer' : 'default',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <span style={{ color: workspace.color, fontSize: 10, fontWeight: 750, letterSpacing: '.14em' }}>{workspace.eyebrow}</span>
                      <span style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: 11 }}>{workspace.status}</span>
                    </div>
                    <h3 style={{ margin: '28px 0 8px', fontSize: 17, lineHeight: 1.2 }}>{workspace.name}</h3>
                    <p style={{ margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.55 }}>{workspace.detail}</p>
                  </article>
                ))}
              </div>

              <div style={{ marginTop: 24 }}>
                <a href="https://island.joyhouse.chat" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--dsw-alias-state-business-primary)', fontSize: 15 }}>
                  {t('islandEntry')}
                </a>
                <p style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.6 }}>{t('islandDetail')}</p>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  marginTop: 24,
                  paddingTop: 20,
                  borderTop: '1px solid var(--dsw-alias-border-l2)',
                  color: 'var(--dsw-alias-label-secondary)',
                  fontSize: 11,
                }}
              >
                <span>Joyhouse Life OS · Powered by DeepSeek Harness</span>
                <span>托管 profile · 固定运行时 · 本地优先</span>
              </div>
            </div>

    </section>
  </ModulePane>
}
