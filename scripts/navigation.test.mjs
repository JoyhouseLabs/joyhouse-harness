import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createNavigation } from '../packages/joyhouse-ui/lib/navigation.js'
import { ModulePane } from '../packages/joyhouse-ui/lib/index.js'

test('module switches keep visited panes, and focus never leaks to another module or chat', () => {
  const nav = createNavigation()
  assert.deepEqual(nav.getSnapshot(), { active: null, focused: false, visited: [] })
  nav.open('creator')
  nav.toggleFocus()
  assert.equal(nav.getSnapshot().focused, true)
  nav.open('knowledge')
  assert.deepEqual(nav.getSnapshot(), { active: 'knowledge', focused: false, visited: ['creator', 'knowledge'] })
  nav.toggleFocus()
  nav.chat()
  assert.deepEqual(nav.getSnapshot(), { active: null, focused: false, visited: ['creator', 'knowledge'] })
  nav.open('creator')
  assert.deepEqual(nav.getSnapshot(), { active: 'creator', focused: false, visited: ['creator', 'knowledge'] })
})

test('stable snapshots avoid redundant renders and subscriptions dispose cleanly', () => {
  const nav = createNavigation()
  let updates = 0
  const stop = nav.subscribe(() => updates++)
  const initial = nav.getSnapshot()
  nav.chat(); nav.toggleFocus()
  assert.equal(nav.getSnapshot(), initial)
  nav.open('workbench'); nav.toggleFocus()
  const focused = nav.getSnapshot()
  nav.open('workbench')
  assert.equal(nav.getSnapshot(), focused)
  assert.equal(updates, 2)
  assert.throws(() => nav.open('missing'), /UNKNOWN_MODULE/)
  assert.equal(nav.getSnapshot(), focused)
  stop(); nav.chat()
  assert.equal(updates, 2)
})

test('inactive and focused panes retain the same child tree instead of discarding editor state', () => {
  const nav = createNavigation()
  const editor = { type: 'textarea', props: { defaultValue: 'unsaved draft' } }
  nav.open('creator')
  const pane = () => ModulePane({ id: 'creator', state: nav.getSnapshot(), children: editor })
  const original = pane()
  assert.equal(original.props.hidden, false)
  nav.open('knowledge')
  const hidden = pane()
  assert.equal(hidden.type, original.type)
  assert.equal(hidden.props.hidden, true)
  assert.equal(hidden.props.style.display, 'none')
  assert.equal(hidden.props.children, editor)
  nav.open('creator'); nav.toggleFocus()
  assert.equal(pane().props.children, editor)
  assert.equal(pane().props.hidden, false)
  nav.chat()
  assert.equal(pane().props.children, editor)
})

test('native navigation bridge is idempotent and a failed selection preserves the current draft', () => {
  const selections = []
  const nav = createNavigation(id => {
    if (id === 'knowledge') throw new Error('panel unavailable')
    selections.push(id)
  })
  nav.open('creator'); nav.open('creator')
  const before = nav.getSnapshot()
  assert.throws(() => nav.open('knowledge'), /panel unavailable/)
  assert.equal(nav.getSnapshot(), before)
  nav.chat(); nav.chat()
  assert.deepEqual(selections, ['creator', null])
})

test('pinned Harness exposes keyed main routing and persistent shell overlay for the portal owner', async () => {
  const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
  const frame = await read('upstream/deepseek-harness/packages/client/ui-layout/src/client/AppFrame.tsx')
  const renderer = await read('upstream/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx')
  assert.match(frame, /renderSlot\('main', \{\}, \{ entryKey: panelId \?\? 'conversation' \}\)/)
  assert.match(frame, /const overlays = useMemo\(\(\) => renderSlot\('shell\.overlay'/)
  assert.match(frame, /data-shell-overlay>\s*\{overlays\}/)
  assert.match(renderer, /data-slot=\{slotKey\} style=\{ANCHOR_STYLE\}/)
  assert.match(renderer, /const ANCHOR_STYLE = \{ display: 'contents' \}/)
})
