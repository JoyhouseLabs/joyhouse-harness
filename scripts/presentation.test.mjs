import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')
async function sources(dir) {
  const paths = await readdir(new URL(dir, root), { recursive: true })
  return Promise.all(paths.filter(path => /\.tsx?$/.test(path)).map(async path => ({ path, text: await read(`${dir}/${path}`) })))
}

test('footer layout targets the official display-contents outlet, not a layout-neutral child wrapper', async () => {
  const renderer = await read('upstream/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx')
  assert.match(renderer, /const ANCHOR_STYLE = \{ display: 'contents' \}/)
  assert.match(renderer, /data-slot=\{slotKey\} style=\{ANCHOR_STYLE\}/)
  for (const path of ['packages/joyhouse-dsh-workbench/src/client/sidebar-actions.tsx', 'packages/joyhouse-dsh-knowledge/src/client/knowledge/knowledge-action.tsx']) {
    const source = await read(path)
    const rule = source.match(/\[data-slot="sidebar\.footer\.action"\]\s*\{([^}]+)\}/)?.[1]
    assert.ok(rule, `${path} must target the real slot outlet`)
    assert.match(rule, /display:\s*flex\s*!important/, 'must override the outlet’s inline display:contents')
    assert.match(rule, /flex-direction:\s*column/)
  }
})

test('custom surfaces use semantic colors available in the pinned Harness theme', async () => {
  const sheet = await read('upstream/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css')
  const declared = new Set([...sheet.matchAll(/(--dsw-alias-[\w-]+)\s*:/g)].map(match => match[1]))
  for (const dir of ['packages/joyhouse-dsh-workbench/src/client', 'packages/joyhouse-dsh-knowledge/src/client', 'packages/joyhouse-dsh-creator/src/client']) {
    for (const { path, text } of await sources(dir)) {
      assert.doesNotMatch(text, /#[0-9a-f]{6}\b|rgba?\(/i, `${path} must not lock colors to dark mode`)
      for (const [, token] of text.matchAll(/var\((--dsw-alias-[\w-]+)/g))
        assert.ok(declared.has(token), `${path} references unavailable token ${token}`)
    }
  }
})
