import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

// Run the packaged plugin with real React/DOM reconciliation. Native keyed main
// intentionally unmounts; the product's persistent portal must retain editors.
test('packaged workspace preserves editor DOM across native routing, focus and sidebar changes', async t => {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { url: 'http://127.0.0.1/' })
  let cleanup = async () => {}
  const previous = new Map()
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  t.after(async () => {
    await cleanup()
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const require = createRequire(new URL('../packages/joyhouse-dsh-workbench/package.json', import.meta.url))
  const React = require('react'), { createRoot } = require('react-dom/client')
  const { act, createElement: h, useSyncExternalStore } = React
  let registration
  window.__ModuleLoader__ = { load(value) { registration = value } }
  await import('../packages/joyhouse-dsh-workbench/lib/client.js?portal-test')
  const plugin = registration.factory(require)
  const slots = [], services = new Map(), listeners = new Set(), disposers = []
  let panel = { activePanelId: null }
  const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
  const snapshot = () => panel
  const selectPanel = activePanelId => { panel = { activePanelId }; for (const fn of listeners) fn() }
  plugin.apply({
    locale: { register: () => () => {}, bind: () => key => key },
    provide: (name, value) => services.set(name, value),
    effect: install => { disposers.push(install()) },
    layout: { selectPanel, panelInfo: { getSnapshot: snapshot, subscribe } },
    slots: { inject: (_name, install) => install(), register: (options, component) => { slots.push({ options, component }); return () => {} } },
  })
  const native = slots.find(x => x.options.name === 'main')
  const overlay = slots.find(x => x.options.name === 'shell.overlay')
  const navigation = services.get('joyhouseNavigation')
  function renderSlot(_name, { state, controls }) {
    return h(React.Fragment, null, controls, ...state.visited.map(id => h('div', { key: id, hidden: state.active !== id, 'data-pane': id }, h('textarea', { 'aria-label': id, defaultValue: '' }))))
  }
  function Frame() {
    const current = useSyncExternalStore(subscribe, snapshot)
    return h(React.Fragment, null,
      h('aside', { 'data-slot': 'sidebar', id: 'sidebar' }, h('button', { id: 'sidebar-toggle' }, 'Toggle')),
      h('div', { 'data-slot': 'main' }, current.activePanelId === native.options.key ? h(native.component, native.options.inject()) : h('div', { id: 'chat' }, 'Native chat')),
      h(overlay.component, { ...overlay.options.inject(), renderSlot }),
    )
  }
  const root = createRoot(document.querySelector('#app'))
  cleanup = async () => { await act(async () => root.unmount()); for (const dispose of disposers) dispose?.() }
  await act(async () => root.render(h(Frame)))
  await act(async () => navigation.open('creator'))
  const editor = document.querySelector('[aria-label="creator"]')
  assert.ok(editor)
  editor.value = 'Unsaved creator draft'
  editor.scrollTop = 24
  await act(async () => navigation.open('knowledge'))
  assert.equal(editor.closest('[data-pane]').hidden, true)
  await act(async () => navigation.chat())
  assert.ok(document.querySelector('#chat'))
  assert.equal(document.querySelector('[data-joyhouse-workspace-dock]'), null)
  assert.equal(editor.isConnected, true, 'hidden parking keeps DOM connected')
  await act(async () => navigation.open('creator'))
  assert.equal(document.querySelector('[aria-label="creator"]'), editor)
  assert.equal(editor.value, 'Unsaved creator draft')
  assert.equal(editor.scrollTop, 24)
  const host = document.querySelector('[data-joyhouse-workspace-host]')
  const sidebar = document.querySelector('#sidebar')
  sidebar.inert = false
  await act(async () => navigation.toggleFocus())
  assert.equal(host.style.position, 'fixed')
  assert.equal(sidebar.inert, true)
  await act(async () => host.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(host.style.position, 'relative')
  assert.equal(sidebar.inert, false)
  assert.equal(document.querySelector('[aria-label="creator"]'), editor)
  // A native session/third-party panel can take over without our bridge
  // redirecting it back to conversation or discarding product drafts.
  await act(async () => selectPanel('another-plugin'))
  assert.equal(panel.activePanelId, 'another-plugin')
  assert.equal(navigation.getSnapshot().active, null)
  await act(async () => navigation.open('creator'))
  assert.equal(document.querySelector('[aria-label="creator"]'), editor)
})
