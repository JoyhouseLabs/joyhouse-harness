import type { Context } from '@deepseek-ai/cordis'

// Structural boundary for the optional official speech Remote, pinned to Harness 0.2.2-rc.1.
// The voice bundle owns Remote mounting; this library neither installs nor enables it.
export interface SpeechCatalog {
  selection: { providerId: string; language: string }
  providers: { id: string; name: string; location: 'host-local' | 'cloud'; preparation: { phase: string } }[]
  maxAudioBytes: number
  maxDurationSeconds: number
}
type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
export interface SpeechService {
  catalog: () => Promise<Result<SpeechCatalog>>
  transcribe: (request: { audioBase64: string; providerId: string; language: string }, signal: AbortSignal) => Promise<Result<{ text: string }>>
}
export function createSpeechStore() {
  let current: SpeechService | null = null
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    set(value: SpeechService | null) { current = value; for (const fn of listeners) fn() },
  }
}
export type SpeechStore = ReturnType<typeof createSpeechStore>
export function connectSpeech(ctx: Context, store: SpeechStore): void {
  ctx.inject(['remote.speech'], scope => {
    scope.effect(() => {
      const api = (scope.get('remote') as unknown as { speech: SpeechService }).speech
      store.set({ catalog: () => api.catalog(), transcribe: (request, signal) => api.transcribe(request, signal) })
      return () => { store.set(null) }
    })
  })
}
export function selectedMicrophone(): string {
  // Same browser preference as the pinned official conversation voice input.
  try { const value = JSON.parse(localStorage.getItem('dsh.voice-input.microphone') ?? 'null'); return typeof value?.id === 'string' ? value.id : '' }
  catch { return '' }
}
export function insertDictation(content: string, text: string, start: number, end: number) {
  const from = Math.max(0, Math.min(start, content.length)), to = Math.max(from, Math.min(end, content.length))
  return { content: content.slice(0, from) + text + content.slice(to), caret: from + text.length }
}
