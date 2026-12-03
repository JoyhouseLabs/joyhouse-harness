import { product } from './product.ts'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function LifeOSBrandMark({ size }: PropsRuntime<'sidebar.brand.mark'>): React.JSX.Element {
  return <span style={{ display: 'grid', placeItems: 'center', width: size, height: size, borderRadius: 7,
    background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary)',
    border: '1px solid var(--dsw-alias-border-l2)', fontSize: size * .38, fontWeight: 800 }}>JH</span>
}

export function LifeOSBrandName(): React.JSX.Element {
  return <span title={product.name} style={{ display: 'block', flexShrink: 0, whiteSpace: 'nowrap', fontSize: 16, letterSpacing: 0, fontWeight: 650, lineHeight: 1.2, color: 'var(--dsw-alias-label-primary)' }}>
    {product.name}
  </span>
}
