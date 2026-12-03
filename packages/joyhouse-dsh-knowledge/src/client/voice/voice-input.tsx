import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import { Recording, RecordingError, audioBase64 } from './audio.ts'
import { insertDictation, selectedMicrophone, type SpeechCatalog, type SpeechStore } from './service.ts'

interface Props { store: SpeechStore; editor: RefObject<HTMLTextAreaElement>; content: string; disabled: boolean; t: (key: string) => string; onChange: (content: string) => void }
interface Operation { capture: Recording; abort: AbortController; content: string; start: number; end: number; catalog: SpeechCatalog; timer?: ReturnType<typeof setTimeout>; finishing: boolean }
type Phase = 'idle' | 'requesting' | 'recording' | 'transcribing'
export function VoiceInput(props: Props): React.JSX.Element | null {
  const { store, t } = props, api = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [catalog, setCatalog] = useState<SpeechCatalog | null>(null), [phase, setPhase] = useState<Phase>('idle')
  const [wave, setWave] = useState<number[]>(Array(48).fill(0)), [seconds, setSeconds] = useState(0)
  const [message, setMessage] = useState(''), [pending, setPending] = useState(''), [level, setLevel] = useState(0)
  const latest = useRef(props); latest.current = props
  const operation = useRef<Operation | null>(null)
  const cancel = () => {
    const op = operation.current; operation.current = null
    if (op) { clearTimeout(op.timer); op.abort.abort(); void op.capture.dispose().catch(() => {}) }
    setPhase('idle'); setLevel(0)
  }
  useEffect(() => {
    if (!api) { setCatalog(null); return }
    let live = true; let timer: ReturnType<typeof setTimeout>
    setCatalog(null)
    const refresh = async () => {
      try { const result = await api.catalog(); if (live) { setCatalog(result.ok ? result.value : null); setMessage(previous => !result.ok ? 'voiceUnavailable' : previous === 'voiceUnavailable' ? '' : previous) } }
      catch { if (live) { setCatalog(null); setMessage('voiceUnavailable') } }
      finally { if (live) timer = setTimeout(() => void refresh(), 5000) }
    }
    void refresh()
    return () => { live = false; clearTimeout(timer) }
  }, [api])
  useEffect(() => { cancel(); setPending(''); return cancel }, [api])
  useEffect(() => { if (props.disabled) cancel() }, [props.disabled])
  useEffect(() => {
    const visibility = () => { if (document.hidden) { cancel(); setMessage('voiceCancelled') } }
    const blur = () => { if (operation.current && phase === 'recording') { cancel(); setMessage('voiceCancelled') } }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && operation.current) { event.preventDefault(); event.stopPropagation(); cancel(); setMessage('voiceCancelled') } }
    document.addEventListener('visibilitychange', visibility); window.addEventListener('blur', blur); window.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('visibilitychange', visibility); window.removeEventListener('blur', blur); window.removeEventListener('keydown', key, true) }
  }, [phase])
  useEffect(() => {
    if (phase !== 'recording') return
    const started = Date.now()
    setWave(Array(48).fill(0)); setSeconds(0)
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const timer = setInterval(() => {
      const volume = Math.min(1, (operation.current?.capture.amplitude() ?? 0) * 5)
      setLevel(volume); setSeconds(Math.floor((Date.now() - started) / 1000))
      setWave(previous => reduced ? Array(48).fill(volume) : [...previous.slice(1), volume])
    }, 80)
    return () => clearInterval(timer)
  }, [phase])
  const insert = (text: string, start: number, end: number) => {
    const current = latest.current, editor = current.editor.current, result = insertDictation(current.content, text, start, end)
    current.onChange(result.content)
    requestAnimationFrame(() => { if (editor?.isConnected && latest.current.editor.current === editor) { editor.focus(); editor.setSelectionRange(result.caret, result.caret) } })
    setMessage('voiceInserted')
  }
  const fail = (error: unknown) => setMessage(error instanceof RecordingError
    ? ({ permission: 'voicePermission', unavailable: 'voiceUnsupported', deviceMissing: 'voiceDevice', empty: 'voiceEmpty', cancelled: 'voiceCancelled', interrupted: 'voiceInterrupted' }[error.kind])
    : 'voiceFailed')
  const finish = async () => {
    const op = operation.current
    if (!op || op.finishing || !api) return
    op.finishing = true; clearTimeout(op.timer); setPhase('transcribing')
    try {
      const audio = await op.capture.stop(op.catalog.maxDurationSeconds)
      if (operation.current !== op || latest.current.disabled) return
      if (audio.byteLength > op.catalog.maxAudioBytes) { setMessage('voiceTooLarge'); return }
      const result = await api.transcribe({ audioBase64: audioBase64(audio), ...op.catalog.selection }, op.abort.signal)
      if (operation.current !== op || latest.current.disabled) return
      if (!result.ok) { setMessage('voiceFailed'); return }
      if (!result.value.text.trim()) { setMessage('voiceEmpty'); return }
      if (latest.current.content !== op.content) { setPending(result.value.text); setMessage('voiceConflict') }
      else insert(result.value.text, op.start, op.end)
    } catch (error) { if (operation.current === op) fail(error) }
    finally { await op.capture.dispose().catch(() => {}); if (operation.current === op) { operation.current = null; setPhase('idle'); setLevel(0) } }
  }
  const start = async () => {
    const current = latest.current, editor = current.editor.current
    if (!api || !catalog || current.disabled || !editor || operation.current || pending) return
    const provider = catalog.providers.find(p => p.id === catalog.selection.providerId)
    if (!provider || !['ready', 'standby'].includes(provider.preparation.phase)) { setMessage('voiceNotReady'); return }
    const op = { capture: new Recording(() => {}, selectedMicrophone()), abort: new AbortController(), content: current.content, start: editor.selectionStart, end: editor.selectionEnd, catalog, finishing: false } as Operation
    operation.current = op; setMessage(''); setPhase('requesting')
    try {
      await op.capture.start(error => { if (operation.current === op) { cancel(); fail(error) } })
      if (operation.current !== op || latest.current.disabled) return
      setPhase('recording'); op.timer = setTimeout(() => void finish(), Math.min(catalog.maxDurationSeconds, (catalog.maxAudioBytes - 44) / 32000) * 1000)
    } catch (error) { if (operation.current === op) { cancel(); fail(error) } }
  }
  if (!api) return null
  const provider = catalog?.providers.find(p => p.id === catalog.selection.providerId)
  return <div style={{ marginTop: 6 }}>
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      {phase === 'idle' ? <button type="button" style={BUTTON} disabled={props.disabled || !!pending || !catalog} onMouseDown={e => e.preventDefault()} onClick={() => void start()}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0014 0v-2M12 19v3m-4 0h8"/></svg>{t('voiceInput')}
      </button> : <div style={{ width: '100%' }}>
        <div role="status" style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 5 }}>{t(phase === 'requesting' ? 'voiceRequesting' : phase === 'recording' ? 'voiceRecording' : 'voiceTranscribing')}{phase === 'recording' && ` · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</div>
        <div data-voice-recording-bar style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '6px 8px', borderRadius: 24, background: 'var(--dsw-alias-bg-module-platform)' }}>
          <button type="button" aria-label={t('voiceCancel')} title={t('voiceCancel')} style={ROUND_BUTTON} onClick={() => { cancel(); setMessage('voiceCancelled') }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>
          </button>
          {phase === 'recording' ? <>
            <div role="meter" aria-label={t('voiceLevel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)} style={{ flex: 1, minWidth: 0, height: 32, color: 'var(--dsw-alias-label-secondary)' }}>
              <svg viewBox="0 0 288 32" width="100%" height="32" preserveAspectRatio="none" aria-hidden="true">
                {wave.map((volume, index) => { const height = 3 + volume * 29; return <rect key={index} x={index * 6 + 1} y={(32 - height) / 2} width="2" height={height} rx="1" fill="currentColor" opacity={0.3 + index / 70}/> })}
              </svg>
            </div>
            <button type="button" aria-label={t('voiceStop')} title={t('voiceStop')} style={ROUND_BUTTON} onClick={() => void finish()}><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg></button>
          </> : <span style={{ flex: 1 }} aria-hidden="true">{t(phase === 'requesting' ? 'voiceRequesting' : 'voiceTranscribing')}</span>}
        </div>
      </div>}
      {provider && <small style={{ color: 'var(--dsw-alias-label-secondary)' }}>{provider.name} · {t(provider.location === 'cloud' ? 'voiceCloud' : 'voiceLocal')}</small>}
    </div>
    {message && <div role="status" aria-live="polite" style={{ marginTop: 5, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>{t(message)}</div>}
    {pending && <div style={{ marginTop: 6 }}><textarea aria-label={t('voiceTranscript')} value={pending} onChange={e => setPending(e.target.value)} rows={3} style={{ width: '100%', color: 'inherit', background: 'var(--dsw-alias-bg-base)' }}/>
      <button type="button" style={BUTTON} disabled={props.disabled} onMouseDown={e => e.preventDefault()} onClick={() => { const editor = props.editor.current; if (editor) { insert(pending, editor.selectionStart, editor.selectionEnd); setPending('') } }}>{t('voiceInsert')}</button>
      <button type="button" style={BUTTON} onClick={() => { setPending(''); setMessage('voiceCancelled') }}>{t('voiceDiscard')}</button></div>}
  </div>
}
const BUTTON: React.CSSProperties = { display: 'inline-flex', gap: 5, alignItems: 'center', padding: '6px 9px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', cursor: 'pointer' }

const ROUND_BUTTON: React.CSSProperties = { ...BUTTON, width: 36, height: 36, flexShrink: 0, padding: 0, justifyContent: 'center', border: 'none', borderRadius: '50%', background: 'var(--dsw-alias-bg-base)' }
