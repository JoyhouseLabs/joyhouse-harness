import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { connectSpeech, createSpeechStore } from '../packages/joyhouse-dsh-knowledge/src/client/voice/service.ts'
// This product integration test uses the pinned runtime's actual generated speech contract.
// The public plugin's portable lifecycle tests are exported separately.
const runtime = createRequire(new URL('../runtime/package.json', import.meta.url))
const { Context } = await import(runtime.resolve('@deepseek-ai/cordis'))
const { default: Registry } = await import(runtime.resolve('@deepseek-ai/dsh-typert-registry'))
const gateway = await import(runtime.resolve('@deepseek-ai/dsh-api-gateway/client'))
const { default: speechContract } = await import(runtime.resolve('@deepseek-ai/dsh-experimental-api-speech-to-text/remote'))

test('library status uses the exact generated official speech catalog wire contract', async t => {
  const ctx = new Context(), store = createSpeechStore(), calls = []
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Registry)
  ctx.provide('connection', {
    interactions: 'answer', isLoopback: true,
    generation: { getSnapshot: () => undefined, subscribe: () => () => {} },
    state: { getSnapshot: () => undefined, subscribe: () => () => {} },
    reconnect() {}, registerGenerationSource: () => () => {}, start: () => ({ stop() {} }),
    rpc: { call: async (...args) => { calls.push(args); return { ok: false, error: { code: 'speech/test', message: 'wire reached', details: {} } } } },
  })
  await ctx.plugin(gateway)
  await ctx.remote.$mount(speechContract)
  await ctx.plugin({ apply: scope => connectSpeech(scope, store) })
  await new Promise(resolve => setTimeout(resolve, 0))
  // Reproduce the 0.5.1 regression against the real gateway argument validator.
  await assert.rejects(() => ctx.remote.speech.catalog(new AbortController().signal), /expected 0 argument.*got 1/)
  await store.getSnapshot().catalog()
  assert.equal(calls.length, 1, 'corrected adapter reaches the transport instead of failing locally')
  assert.ok(JSON.stringify(calls).includes('speech/catalog'))
})
