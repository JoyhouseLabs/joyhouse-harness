import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { connectSpeech, createSpeechStore, insertDictation } from '../packages/joyhouse-dsh-knowledge/src/client/voice/service.ts'
const require = createRequire(new URL('../packages/joyhouse-dsh-knowledge/package.json', import.meta.url))
const { Context, Service } = await import(require.resolve('@deepseek-ai/cordis'))

test('speech is optional and follows real Cordis namespace mount/disposal without installing it', async t => {
  const ctx = new Context(), store = createSpeechStore()
  t.after(() => ctx.fiber.dispose())
  class Remote extends Service { constructor() { super(ctx, 'remote') } }
  new Remote()
  await ctx.plugin({ apply: scope => connectSpeech(scope, store) })
  assert.equal(store.getSnapshot(), null)
  const calls = []
  const api = {
    async catalog(...args) { assert.equal(args.length, 0, 'official catalog has no cancellation parameter'); calls.push(['catalog']); return { ok: true, value: 'catalog' } },
    async transcribe(request, signal) { calls.push(['transcribe', request, signal]); return { ok: true, value: { text: 'hello' } } },
  }
  const speech = ctx.plugin({ apply: scope => scope.provide('remote.speech', api) })
  await speech
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(store.getSnapshot())
  const signal = new AbortController().signal, request = { audioBase64: 'data', providerId: 'test', language: 'auto' }
  assert.deepEqual(await store.getSnapshot().catalog(), { ok: true, value: 'catalog' })
  assert.deepEqual(await store.getSnapshot().transcribe(request, signal), { ok: true, value: { text: 'hello' } })
  assert.deepEqual(calls, [['catalog'], ['transcribe', request, signal]])
  await speech.dispose()
  assert.equal(store.getSnapshot(), null)
})

test('dictation respects Markdown text, Unicode and selected insertion bounds', () => {
  assert.deepEqual(insertDictation('## 今日\n前后', '散步', 7, 7), { content: '## 今日\n前散步后', caret: 9 })
  assert.deepEqual(insertDictation('a旧内容z', '你好🌱', 1, 4), { content: 'a你好🌱z', caret: 5 })
  assert.deepEqual(insertDictation('abc', 'd', 99, 99), { content: 'abcd', caret: 4 })
})
