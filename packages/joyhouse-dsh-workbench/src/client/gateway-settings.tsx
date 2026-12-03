import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  requestJoyHouseGateway,
  type JoyHouseGatewayMethod,
  type JoyHouseGatewayStatus,
} from './gateway-bridge.ts'
import type { JoyHouseKey } from './locales.ts'

export interface JoyHouseGatewayInjected {
  t: (key: JoyHouseKey) => string
}

export type JoyHouseGatewaySettingsProps =
  PropsRuntime<'settings.section'> & InjectFace<JoyHouseGatewayInjected>

type ViewState =
  | { kind: 'loading' }
  | { kind: 'ready'; status: JoyHouseGatewayStatus }
  | { kind: 'error'; message: string }

const featureGrid: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: 10,
  marginTop: 24,
}

const actionButton: CSSProperties = {
  minHeight: 42,
  padding: '0 18px',
  border: 0,
  borderRadius: 12,
  color: 'var(--dsw-alias-label-primary-foreground)',
  background: 'var(--dsw-alias-button-primary-fill)',
  boxShadow: 'none',
  cursor: 'pointer',
  font: 'inherit',
  fontSize: 14,
  fontWeight: 700,
}

/** Optional hosted-model settings; never mounted by first-run onboarding. */
export function JoyHouseGatewaySettings({ close, t }: JoyHouseGatewaySettingsProps): ReactNode {
  const [view, setView] = useState<ViewState>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const polling = useRef(false)

  async function run(method: JoyHouseGatewayMethod): Promise<void> {
    if (polling.current) return
    polling.current = true
    if (method !== 'status') setBusy(true)
    try {
      const status = await requestJoyHouseGateway(method)
      setView({ kind: 'ready', status })
    } catch (error) {
      setView({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      polling.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    void run('status')
  }, [])

  useEffect(() => {
    if (view.kind !== 'ready' || view.status.phase !== 'pending') return
    const timer = window.setInterval(() => { void run('sync') }, 3_000)
    return () => { window.clearInterval(timer) }
  }, [view.kind, view.kind === 'ready' ? view.status.phase : undefined])

  useEffect(() => {
    if (view.kind !== 'loading') titleRef.current?.focus()
  }, [view.kind])

  if (view.kind === 'loading') return <p role="status">{t('gatewayChecking')}</p>

  const phase = view.kind === 'ready' ? view.status.phase : 'error'
  const primary = phase === 'needs-checkout'
    ? { label: busy ? t('gatewaySubscribing') : t('gatewaySubscribe'), method: 'checkout' as const }
    : phase === 'pending'
      ? { label: busy ? t('gatewayChecking') : t('gatewayCheck'), method: 'sync' as const }
      : { label: t('gatewayRetry'), method: 'status' as const }

  const statusTitle = phase === 'pending'
    ? t('gatewayPendingTitle')
    : phase === 'configuration-required'
      ? t('gatewayConfiguredTitle')
      : phase === 'active'
        ? t('gatewayActivated')
        : view.kind === 'error' ? t('gatewayErrorTitle') : undefined

  const statusBody = phase === 'pending'
    ? t('gatewayPendingBody')
    : phase === 'configuration-required'
      ? t('gatewayConfiguredBody')
      : view.kind === 'error' ? view.message : undefined

  return (
    <section data-joyhouse-surface>
      <div style={{
        width: '100%',
        maxHeight: 'calc(100vh - 32px)',
        overflowY: 'auto',
        boxSizing: 'border-box',
        padding: 'clamp(24px, 5vw, 40px)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 20,
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
      }} aria-labelledby="joyhouse-gateway-title">
        <p style={{ margin: '0 0 12px', color: 'var(--dsw-alias-state-business-primary)', fontSize: 11, fontWeight: 800, letterSpacing: '.15em' }}>
          {t('gatewayEyebrow')}
        </p>
        <h2 id="joyhouse-gateway-title" ref={titleRef} tabIndex={-1} style={{ margin: 0, outline: 0, fontSize: 'clamp(25px, 4vw, 36px)', lineHeight: 1.12, letterSpacing: '-.03em' }}>
          {t('gatewayTitle')}
        </h2>
        <p style={{ maxWidth: 580, margin: '16px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: 15, lineHeight: 1.7 }}>
          {t('gatewayIntro')}
        </p>

        <div style={featureGrid}>
          {([
            ['gatewayModel', 'gatewayModelDetail'],
            ['gatewayBilling', 'gatewayBillingDetail'],
            ['gatewayLocal', 'gatewayLocalDetail'],
          ] as const).map(([title, detail]) => (
            <div key={title} style={{ padding: 15, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 14, background: 'var(--dsw-alias-bg-module-platform)' }}>
              <strong style={{ display: 'block', fontSize: 13 }}>{t(title)}</strong>
              <span style={{ display: 'block', marginTop: 7, color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: 1.5 }}>{t(detail)}</span>
            </div>
          ))}
        </div>

        {statusTitle !== undefined && (
          <div style={{ marginTop: 18, padding: 14, border: `1px solid ${phase === 'error' || phase === 'configuration-required' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-interactive-bg-active)'}`, borderRadius: 12, background: 'var(--dsw-alias-border-l2)' }}>
            <strong style={{ display: 'block', color: phase === 'error' || phase === 'configuration-required' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-business-primary)', fontSize: 13 }}>{statusTitle}</strong>
            {statusBody !== undefined && <span style={{ display: 'block', marginTop: 6, color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: 1.55 }}>{statusBody}</span>}
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 22 }}>
          <button type="button" onClick={close} style={{ minHeight: 40, padding: '0 4px', border: 0, color: 'var(--dsw-alias-label-secondary)', background: 'transparent', cursor: 'pointer', font: 'inherit', fontSize: 13 }}>
            {t('gatewayClose')}
          </button>
          {phase !== 'active' && (
            <button type="button" disabled={busy} onClick={() => { void run(primary.method) }} style={{ ...actionButton, opacity: busy ? .62 : 1, cursor: busy ? 'wait' : 'pointer' }}>
              {primary.label}
            </button>
          )}
        </div>
        <p style={{ margin: '18px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: 11, lineHeight: 1.5 }}>
          {t('gatewayPrivate')}
        </p>
      </div>
    </section>
  )
}
